import { TaskPdfs, type PdfProgress } from "./pdf";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ShareInfo } from "agent-team-wire/protocol/shares";
import { bindSearch } from "./delegate";
import type { ProjectManager } from "../project/manager";
import type { Workspace } from "../workspace/workspace";
import {
  searchGrant,
  searchFilter,
  searchResult,
  type SearchFilter,
  type SearchRun,
  type SearchResult,
} from "agent-team-wire/protocol/task-search";
import { DeviceSearch } from "./device";
import type { Libraries } from "../libraries";
import type { RemoteHost } from "../remote";

type Ready = {
  type: "task_search_status";
  workspaceId: string;
  agentId: string;
  state: "ready" | "searching" | "done" | "closed" | "failed";
  error?: string;
  expires?: number;
  requestId?: number;
  runs?: SearchRun[];
};
type Grant = {
  agentId: string;
  socket: object;
  cancel: () => void;
  parent?: RemoteHost;
  use: (filter: SearchFilter) => Promise<string>;
  changed: (host: RemoteHost) => void;
};
export type ShareSearch = {
  list(): ShareInfo[];
  search(input: unknown): Promise<unknown>;
  cancelSearch(grant: string): void;
};
type Providers = {
  projects: ProjectManager;
  tasks: Map<string, Workspace>;
  library: () => Libraries | undefined;
  local?: (id: string) => ShareSearch | undefined;
  remote: (id: string) => RemoteHost | undefined;
};

export class TaskSearches {
  private active = new Map<string, Grant>();
  private readonly pdf: TaskPdfs;
  constructor(private readonly providers: Providers) {
    this.pdf = new TaskPdfs(providers.remote);
  }
  close(socket?: object) {
    this.pdf.close(socket);
    for (const item of this.active.values()) if (!socket || item.socket === socket) item.cancel();
  }
  attach(host: RemoteHost) {
    host.onTaskSearch = (raw) => {
      const { grant, filter } = z
        .object({ grant: z.uuid(), filter: searchFilter.optional() })
        .parse(raw);
      const item = this.active.get(grant);
      if (!item || item.parent !== host || !host.connected) throw Error("No search permission");
      if (!filter) {
        item.cancel();
        return;
      }
      return item.use(filter);
    };
  }
  changed(host: RemoteHost) {
    this.pdf.changed();
    for (const job of this.active.values()) job.changed(host);
  }
  route(socket: object, raw: unknown, send: (event: Ready | PdfProgress) => void) {
    if (!raw || typeof raw !== "object" || !("type" in raw)) return false;
    if (raw.type === "extract_images") {
      this.pdf.run(socket, raw, send);
      return true;
    }
    if (raw.type === "cancel_task_search") {
      this.close(socket);
      return true;
    }
    if (raw.type !== "grant_task_search") return false;
    const parsed = searchGrant.safeParse(raw);
    if (!parsed.success) throw Error("Invalid search selection");
    this.close(socket);
    const { workspaceId, agentId, targets, requestId } = parsed.data;
    const status = (state: Ready["state"], extra?: Partial<Ready>) =>
      send({ type: "task_search_status", workspaceId, agentId, requestId, state, ...extra });
    const { tasks, projects, library, remote, local } = this.providers;
    if ([...this.active.values()].some((item) => item.agentId === agentId)) {
      status("failed", { error: "This agent already has a search permission." });
      return true;
    }
    const w = tasks.get(workspaceId);
    const portable = library()?.resource(workspaceId, false);
    const parent = portable && remote(portable.hostId);
    const libraryId = parent?.libraryId;
    const owner = w?.agents.get(agentId);
    const session = owner?.session;
    const hostId = w?.hostId;
    const link = w?.projectLink;
    // A PDF may be selected after the tool has finished. Keep the identity
    // of the granting conversation, including its original project boundary.
    const ownerLive = () => {
      if (w)
        return (
          tasks.get(workspaceId) === w &&
          w.task === true &&
          !w.isArchived &&
          w.hostId === hostId &&
          w.projectLink === link &&
          !!owner &&
          w.agents.get(agentId) === owner &&
          owner.session === session
        );
      return !!(
        parent?.connected &&
        remote(parent.id) === parent &&
        libraryId &&
        parent.libraryId === libraryId &&
        library()
          ?.view()
          .workspaces.some(
            (t) =>
              t.id === workspaceId &&
              t.hostId === parent.id &&
              t.task === true &&
              !t.archivedAt &&
              t.projectLink?.projectId === portable?.projectId &&
              t.agents.some((a) => a.id === agentId),
          )
      );
    };
    const grant = randomUUID();
    const expires = Date.now() + 300000;
    const binding = { grant, expires, workspaceId, agentId };
    const scope = new AbortController();
    const devices = targets.map(({ device, share, version }) => {
      const host = remote(device);
      const shares = host ? undefined : local?.(device);
      const available = () =>
        (host
          ? remote(device) === host && host.connected && host.settings.shares
          : shares?.list()) || [];
      const live = () => available().some((s) => s.id === share && s.version === version);
      return {
        device,
        shares,
        host,
        live,
        ref: { share, version },
        connection: new AbortController(),
      };
    });
    if (devices.some((d) => !d.live()) || !ownerLive()) {
      status("failed", { error: "Device or folder unavailable. Choose again." });
      return true;
    }
    let used = false;
    let release: (() => void) | undefined;
    const untrack: (() => void)[] = [];
    const timer = setTimeout(() => cancel(), 300000);
    timer.unref?.();
    const cancel = () => {
      if (!this.active.delete(grant)) return;
      clearTimeout(timer);
      scope.abort();
      for (const remove of untrack) remove();
      release?.();
      if (parent?.connected) parent.channel.notify("end_search", { grant }, { replay: false });
      status("closed");
    };
    const use = async (filter: SearchFilter) => {
      if (used || scope.signal.aborted || Date.now() >= expires || !ownerLive())
        throw Error("Search permission expired");
      used = true;
      status("searching", { runs: targets.map((t) => ({ device: t.device, status: "running" })) });
      let pending = devices.length;
      const jobs = new DeviceSearch<SearchResult>(
        targets.map((t) => t.device),
        scope.signal,
        (device) => {
          const d = devices.find((x) => x.device === device)!;
          if (!d.live()) return;
          return {
            device,
            grant: scope.signal,
            connection: d.connection.signal,
            search: async (_, signal) => {
              const body = {
                ...binding,
                expires: Math.min(expires, Date.now() + 14000),
                ref: d.ref,
                filter,
              };
              const abort = () => {
                if (d.host?.connected)
                  d.host.channel.notify("stop_metadata", { grant }, { replay: false });
                else d.shares?.cancelSearch(grant);
              };
              signal.addEventListener("abort", abort, { once: true });
              try {
                const data = d.host
                  ? await d.host.request("search_metadata", body)
                  : await d.shares!.search(body);
                signal.throwIfAborted();
                if (!d.live() || Date.now() >= expires) throw Error("Search permission expired");
                return searchResult.parse(data);
              } finally {
                signal.removeEventListener("abort", abort);
              }
            },
          };
        },
        () => {
          if (!ownerLive()) cancel();
          else if (--pending && !scope.signal.aborted) status("searching", { runs: snapshot() });
        },
      );
      function snapshot(): SearchRun[] {
        return jobs.snapshot().map((run, i) => {
          const d = devices[i];
          if (!d.live() || d.connection.signal.aborted)
            return { device: d.device, status: "offline" };
          if (run.status === "done")
            return { device: d.device, status: run.status, result: run.result };
          return { device: d.device, status: run.status };
        });
      }
      await jobs.start();
      if (!ownerLive()) cancel();
      scope.signal.throwIfAborted();
      const runs = snapshot();
      this.pdf.remember(socket, {
        requestId,
        workspaceId,
        agentId,
        targets,
        runs,
        expires: Date.now() + 300000,
        live: ownerLive,
      });
      status("done", { runs });
      return JSON.stringify(
        runs.map((run, i) => ({ ...run, share: devices[i].ref.share })),
        (key, value: unknown) => (key === "revision" ? undefined : value),
      );
    };
    this.active.set(grant, {
      agentId,
      socket,
      cancel,
      parent,
      use,
      changed: (host) => {
        if (!ownerLive() || (host.id === hostId && !host.connected)) cancel();
        else for (const d of devices) if (d.device === host.id && !d.live()) d.connection.abort();
      },
    });
    const failed = () => {
      if (!scope.signal.aborted) {
        cancel();
        status("failed", { error: "Choose an idle conversation and an available agent." });
      }
    };
    if (projects.permissions) {
      try {
        for (const { device, share } of targets)
          untrack.push(
            projects.permissions.track(
              {
                workspaceId,
                agentId,
                agentName: owner?.info.name ?? agentId,
                hostId: device,
                projectId: link?.projectId ?? portable?.projectId,
                action: "files",
                target: "find_files · " + share,
                valid: ownerLive,
              },
              expires,
              cancel,
            ),
          );
      } catch {
        cancel();
        status("failed", { error: "Search permission denied." });
        return true;
      }
    }
    if (parent) {
      void parent.request("bind_search", { ...binding, library: parent.libraryId }).then(() => {
        if (!scope.signal.aborted) status("ready", { expires });
      }, failed);
    } else {
      try {
        release = bindSearch(projects, (id) => tasks.get(id), binding, use, cancel);
        status("ready", { expires });
      } catch {
        failed();
      }
    }
    return true;
  }
}
