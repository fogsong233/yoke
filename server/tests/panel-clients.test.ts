import { expect, it, vi } from "vitest";
import type { Libraries } from "../core/libraries";
import { PanelClients } from "../core/panel-clients";
import type { ProjectPlugins } from "../core/project/plugins";
import type { SurfaceRegistration } from "yoke-wire/protocol/surface";
import { SurfaceSessions } from "../core/surface/sessions";
import { setupProjects } from "./projectHarness";

function setup() {
  const { manager, workspaces } = setupProjects();
  const socket = { readyState: 1 };
  const surfaces = new SurfaceSessions<typeof socket>();
  const connect = vi.spyOn(surfaces, "connect");
  const searches = { route: vi.fn(() => false), close: vi.fn() };
  const library = {
    route: vi.fn<Libraries["route"]>(),
    bindSurface: vi.fn<Libraries["bindSurface"]>(),
  };
  const plugins = { receive: vi.fn<ProjectPlugins["receive"]>() };
  const resource = { hostId: "device", archivedAt: null as number | null };
  const clients = new PanelClients<typeof socket>({
    projects: manager,
    workspaces,
    surfaces,
    plugins,
    searches,
    library: () => library,
    resource: (id) => (id === "work" ? resource : undefined),
    resourcesChanged: () => {},
    store: { loadPermissions: () => undefined, savePermissions: () => {} },
  });
  const browser = {
    owner: true,
    allowed: vi.fn(() => true),
    canConfirm: vi.fn(() => false),
    reply: vi.fn(),
    writeSurface: vi.fn(),
    closeSurface: vi.fn(),
  };
  return { clients, socket, browser, connect, searches, library, plugins, resource };
}

it("keeps owner and plugin confirmation rights separate and invalidates previous connections", async () => {
  const { clients, socket, browser, plugins, library, searches } = setup();
  const { capabilities } = clients.connect(socket, browser);
  expect(capabilities.permissions).toBe(true);
  const plugin = { type: "plugin_state", workspaceId: "work" };
  await clients.route(socket, plugin);
  const access = library.route.mock.calls[0][2]!;
  expect(access.authorized()).toBe(true);
  expect(access.canConfirm()).toBe(false);
  expect(plugins.receive).toHaveBeenCalledWith(
    plugin,
    access.authorized,
    browser.reply,
    access.canConfirm,
  );
  browser.canConfirm.mockReturnValue(true);
  expect(access.canConfirm()).toBe(true);
  clients.disconnect(socket);
  expect(searches.close).toHaveBeenCalledWith(socket);
  clients.connect(socket, browser);
  expect(access.authorized()).toBe(false);
  expect(access.canConfirm()).toBe(false);
  library.route.mockResolvedValue(undefined);
  await clients.route(socket, plugin);
  expect(plugins.receive).toHaveBeenCalledTimes(1);
  expect(searches.route).not.toHaveBeenCalled();
  clients.close();
});

it("limits control to an active workspace on the same device and rechecks session validity", () => {
  const { clients, socket, browser, connect, resource } = setup();
  const { authorized } = clients.connect(socket, browser);
  const [, access, write] = connect.mock.calls[0];
  const surface: SurfaceRegistration = {
    id: "screen",
    hostId: "device",
    kind: "browser",
    title: "Browser",
    width: 800,
    height: 600,
    available: true,
  };
  expect(access.canControl(surface, "human", "work")).toBe(true);
  expect(access.canControl(surface, "human", "missing")).toBe(false);
  resource.hostId = "other";
  expect(access.canControl(surface, "human", "work")).toBe(false);
  resource.hostId = "device";
  resource.archivedAt = 100;
  expect(access.canControl(surface, "human", "work")).toBe(false);
  expect(access.canControl(surface, "human")).toBe(true);
  clients.disconnect(socket);
  expect(authorized()).toBe(false);
  expect(() => write({})).toThrow("Browser connection closed");
  expect(access.canWatch(surface)).toBe(true);
  browser.allowed.mockReturnValue(false);
  expect(access.canWatch(surface)).toBe(false);
  expect(access.canControl(surface, "human")).toBe(false);
  clients.close();
});
