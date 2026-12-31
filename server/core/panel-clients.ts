import { pluginClientTypes } from "yoke-wire/protocol/plugin";
import type { Libraries } from "./libraries";
import type { PermissionPolicy } from "./permissions/policy";
import { Permissions } from "./permissions/service";
import type { ProjectManager } from "./project/manager";
import type { ProjectPlugins } from "./project/plugins";
import type { TaskSearches } from "./search/tasks";
import { bindSurfaceAgent } from "./surface/delegate";
import type { SurfaceClientAccess } from "./surface/router";
import type { SurfaceSessions } from "./surface/sessions";
import { peerResourcesChanged } from "./transport/browser-peers";
import type { Workspace } from "./workspace/workspace";
import type { UsagePanel } from "./usage/panel";

interface Services<Socket> {
  projects: ProjectManager;
  workspaces: ReadonlyMap<string, Workspace>;
  plugins: Pick<ProjectPlugins, "receive">;
  searches: Pick<TaskSearches, "route" | "close">;
  surfaces: Pick<SurfaceSessions<Socket>, "connect" | "disconnect" | "close" | "route">;
  library: () => Pick<Libraries, "route" | "bindSurface"> | undefined;
  usage?: UsagePanel;
  resource: (id: string) => { hostId?: string; archivedAt?: number | null } | undefined;
  resourcesChanged: () => void;
  store: { loadPermissions(): unknown; savePermissions(policy: PermissionPolicy): void };
}

interface Browser extends Pick<SurfaceClientAccess, "delegationAllowed" | "bindPeer"> {
  owner: boolean;
  allowed: () => boolean;
  canConfirm: () => boolean;
  reply: (body: unknown) => void;
  writeSurface: (body: unknown) => void | Promise<void>;
  closeSurface: () => void;
}

interface Connection {
  browser: Browser;
  authorized: () => boolean;
  usage: AbortController;
}

// The environment authenticates the browser and writes frames. Both centers
// use the same live connection for owner actions, plugins, searches and screens.
export class PanelClients<Socket extends { readonly readyState: number }> {
  private readonly connections = new Map<Socket, Connection>();
  private readonly permissions: Permissions;

  constructor(private readonly services: Services<Socket>) {
    const { store, projects } = services;
    this.permissions = new Permissions({
      load: () => store.loadPermissions(),
      save: (policy) => store.savePermissions(policy),
      changed: (state) => {
        for (const { browser, authorized } of this.connections.values()) {
          if (browser.owner && authorized()) browser.reply(state);
        }
      },
    });
    projects.setPermissions(this.permissions);
  }

  [Symbol.iterator]() {
    return this.connections.keys();
  }
  get size() {
    return this.connections.size;
  }
  has(socket: Socket) {
    return this.connections.has(socket);
  }

  connect(socket: Socket, browser: Browser) {
    const { surfaces, workspaces, projects, resource } = this.services;
    if (this.connections.has(socket)) this.disconnect(socket);
    const authorized = () =>
      this.connections.get(socket) === connection && socket.readyState === 1 && browser.allowed();
    const connection: Connection = { browser, authorized, usage: new AbortController() };
    this.connections.set(socket, connection);
    // A confirmed delegation can outlive the socket. Keep its session check
    // separate from the live connection required for requests and delivery.
    surfaces.connect(
      socket,
      {
        canWatch: browser.allowed,
        delegationAllowed: browser.delegationAllowed,
        delegate: (request) =>
          this.services.library()?.bindSurface(request, this.permissions) ??
          bindSurfaceAgent(workspaces, projects, request),
        canControl: (surface, _holder, workspaceId) => {
          if (!browser.allowed()) return false;
          if (!workspaceId) return true;
          const workspace = resource(workspaceId);
          return workspace?.hostId === surface.hostId && !workspace.archivedAt;
        },
        bindPeer: browser.bindPeer,
      },
      (message) => {
        if (!authorized()) throw Error("Browser connection closed");
        return browser.writeSurface(message);
      },
      browser.closeSurface,
    );
    return {
      authorized,
      capabilities: {
        projectPlugins: true,
        ...(this.services.usage && { usageLedger: true }),
        ...(browser.owner && { permissions: true }),
      },
    };
  }

  disconnect(socket: Socket) {
    this.connections.get(socket)?.usage.abort();
    this.services.surfaces.disconnect(socket);
    this.services.searches.close(socket);
    this.connections.delete(socket);
  }

  close() {
    for (const connection of this.connections.values()) connection.usage.abort();
    this.connections.clear();
    this.permissions.close();
    this.services.searches.close();
    this.services.surfaces.close();
  }

  changed(message: unknown) {
    const resources = peerResourcesChanged(message);
    if (resources) this.services.resourcesChanged();
    if (
      resources ||
      (message &&
        typeof message === "object" &&
        "type" in message &&
        (message.type === "agent_removed" ||
          message.type === "agent_updated" ||
          message.type === "project_deleted"))
    )
      queueMicrotask(() => this.permissions.revalidate());
  }

  // Only unhandled messages fall through to the center's workspace commands.
  // Keep synchronous frames synchronous and let each transport report async failures.
  route(socket: Socket, raw: unknown) {
    const connection = this.connections.get(socket);
    if (!connection) return true;
    const { authorized, browser } = connection;
    const { reply } = browser;
    const usage = this.services.usage?.route(
      raw,
      reply,
      authorized,
      browser.owner,
      connection.usage.signal,
    );
    if (usage) return usage;
    if (this.permissions.route(raw, reply, () => browser.owner && authorized())) return true;
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      typeof raw.type === "string" &&
      pluginClientTypes.has(raw.type)
    )
      return this.plugin(raw, connection);
    const { surfaces, searches, library } = this.services;
    if (surfaces.route(socket, raw) || searches.route(socket, raw, reply)) return true;
    return library()?.route(raw, reply);
  }

  private async plugin(raw: unknown, { browser, authorized }: Connection) {
    // Permission management on an open loopback panel does not confer the
    // right to confirm plugin actions, which may require an individual login.
    const canConfirm = () => authorized() && browser.canConfirm();
    return (
      this.services.library()?.route(raw, browser.reply, { authorized, canConfirm }) ??
      this.services.plugins.receive(raw, authorized, browser.reply, canConfirm)
    );
  }
}
