import { createHash, randomUUID } from "node:crypto";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import { libraryExecution, type LibraryDevice } from "yoke-wire/protocol/library";
import { transferReply } from "yoke-wire/protocol/transfer";
import { FILE_IDLE_MS } from "yoke-wire/kernel/bindings";
import type { RemoteHost } from "./remote";

type Command = ReturnType<typeof libraryExecution.parse>["command"];
type FileCommand = Extract<Command, { method: "transfer" | "rtc" }>;
type Receive = (method: string, payload: unknown) => unknown;
export function libraryExecutionId(library: string, id: string) {
  return createHash("sha256").update(library).update("/").update(id).digest("hex");
}
export type LibraryTarget = {
  info(): LibraryDevice;
  online(): boolean;
  request(method: Command["method"], payload: unknown): Promise<unknown>;
  attach(id: string, receive: Receive): () => void;
};

const targets = new WeakMap<RemoteHost, LibraryTarget>();
export function remoteLibraryTarget(host: RemoteHost): LibraryTarget {
  const known = targets.get(host);
  if (known) return known;
  const target: LibraryTarget = {
    info: () => ({ id: host.id, label: host.label, ...host.settings }),
    online: () => host.connected,
    request: (method, payload) => {
      if (method === "destroy") return Promise.resolve(host.channel.notify(method, payload));
      if (method === "action") return host.channel.call(method, payload);
      return host.request(method, payload);
    },
    attach: (id, receive) => host.attachRelay(id, receive),
  };
  targets.set(host, target);
  return target;
}

export interface ExecutionOwner {
  host: RemoteHost;
  library: string;
  online(): boolean;
  owns(workspaceId: string, hostId: string, agentId: string, cwd?: string): boolean;
}

type Session = {
  workspaceId: string;
  hostId: string;
  id: string;
  live(): boolean;
  dispose(): void;
};
type FileHandle = {
  target: LibraryTarget;
  cwd: string;
  principal: string;
  owner: string;
  refresh(): void;
  finish(): void;
  release(): void;
};

// A relay is bound to the authenticated library and to a specific target
// connection. The executor's agent ID belongs to a separate namespace.
export class LibraryExecution {
  private readonly sessions = new Map<string, Session>();
  private readonly files = new Map<string, FileHandle>();
  private readonly principal = randomUUID();
  private closed = false;
  private opening = 0;
  constructor(
    private readonly owner: ExecutionOwner,
    private readonly target: (id: string) => LibraryTarget | undefined,
  ) {}

  private name(key: string) {
    return libraryExecutionId(this.owner.library, key);
  }

  async execute(input: unknown) {
    const { library, hostId, command } = libraryExecution.parse(input);
    if (
      this.closed ||
      library !== this.owner.library ||
      !this.owner.online() ||
      hostId === this.owner.host.id
    )
      throw new DeviceUnavailable(503);
    const target = this.target(hostId);
    if (!target?.online()) throw new DeviceUnavailable(503);
    const live = () =>
      !this.closed && this.owner.online() && this.target(hostId) === target && target.online();
    const { method, payload } = command;
    switch (method) {
      case "restore":
      case "restore_task": {
        const { id, workspaceId, state, account } = payload;
        const { cwd, task } = state.config;
        const owns = (path?: string) => this.owner.owns(workspaceId, hostId, id, path);
        if (!owns(cwd) || !!task !== (method === "restore_task"))
          throw Error("Session does not belong to this library and device");
        const executorId = this.name(id);
        const previous = this.sessions.get(id);
        if (previous) {
          if (previous.live()) throw Error("Session already exists");
          previous.dispose();
        }
        const binding: Session = {
          id: executorId,
          workspaceId,
          hostId,
          live: () => live() && owns() && this.sessions.get(id) === binding,
          dispose: () => {
            if (this.sessions.get(id) !== binding) return;
            this.sessions.delete(id);
            detach();
            void target.request("destroy", { id: executorId }).catch(() => {});
          },
        };
        const detach = target.attach(executorId, (kind, frame) => {
          if (!binding.live()) return;
          const data = {
            ...(frame as object),
            id,
            ...(kind === "node_sync_usage" && { agentId: id }),
          };
          const envelope = { library, hostId, method: kind, payload: data };
          if (kind === "event") {
            this.owner.host.channel.notify("library_session", envelope);
            return;
          }
          if (kind === "tool" || kind === "surface_tool" || kind === "node_sync_usage")
            return this.owner.host.channel.call("library_session", envelope);
        });
        this.sessions.set(id, binding);
        try {
          const { providerEnv: _credentials, ...config } = state.config;
          return await target.request(method, {
            id: executorId,
            workspaceId: this.name(workspaceId),
            recordOwner: { kind: "library", libraryId: library },
            account,
            state: { ...state, config },
          });
        } catch (error) {
          binding.dispose();
          throw error;
        }
      }
      case "destroy": {
        const binding = this.sessions.get(payload.id);
        if (binding?.hostId === hostId) binding.dispose();
        return;
      }
      case "action": {
        const binding = this.sessions.get(payload.id);
        if (!binding?.live() || !this.owner.owns(binding.workspaceId, hostId, payload.id))
          throw Error("Session unavailable");
        return target.request(method, { ...payload, id: binding.id });
      }
      case "transfer":
      case "rtc":
        return this.file(target, command, live);
      default:
        if (method === "resolve" && payload.createIfMissing)
          throw Error("Remote library directories must already exist");
        const result = await target.request(method, payload);
        if (!live()) throw new DeviceUnavailable(503);
        return result;
    }
  }

  private async file(target: LibraryTarget, command: FileCommand, live: () => boolean) {
    const { method, payload } = command;
    const principal = this.name(`${this.principal}/${payload.principal ?? ""}`);
    const owner = this.name(payload.id ?? "files");
    const location = { cwd: payload.cwd, id: owner, principal };
    const operation = method === "transfer" ? command.payload.request : command.payload.command;
    const id = "id" in operation ? operation.id : undefined;
    const handle = id && this.files.get(id);
    if (id) {
      if (
        !handle ||
        handle.target !== target ||
        handle.cwd !== payload.cwd ||
        handle.principal !== principal ||
        handle.owner !== owner
      )
        throw Error("Transfer does not belong to this library");
      handle.refresh();
    } else if (this.files.size + this.opening >= 128) throw Error("Too many library transfers");

    if (method === "rtc") {
      if (operation.op === "local" && this.files.get(operation.target)?.principal !== principal)
        throw Error("Transfer does not belong to this library");
      return target.request(method, { ...location, command: operation });
    }
    if (!id) this.opening++;
    const result = await target
      .request(method, { ...location, request: operation })
      .then((reply) => transferReply.parse(reply))
      .finally(() => {
        if (!id) this.opening--;
      });
    if (result.op === "open" || result.op === "create") {
      const { id } = result;
      const finish = () => {
        clearTimeout(timer);
        this.files.delete(id);
      };
      const release = () => {
        finish();
        void target
          .request("transfer", { ...location, request: { op: "cancel", id } })
          .catch(() => {});
      };
      const timer = setTimeout(release, FILE_IDLE_MS).unref();
      this.files.set(id, {
        target,
        cwd: payload.cwd,
        principal,
        owner,
        release,
        finish,
        refresh: () => timer.refresh(),
      });
      if (!live()) {
        release();
        throw new DeviceUnavailable(503);
      }
    } else if (
      id &&
      (result.op === "commit" ||
        result.op === "cancel" ||
        (result.op === "read" && result.sha256 && !("resume" in operation)))
    ) {
      if (handle) handle.finish();
    }
    return result;
  }

  revalidate() {
    for (const binding of this.sessions.values()) if (!binding.live()) binding.dispose();
    for (const handle of this.files.values()) if (!handle.target.online()) handle.release();
  }

  close() {
    this.closed = true;
    for (const binding of this.sessions.values()) binding.dispose();
    for (const handle of this.files.values()) handle.release();
  }
}
