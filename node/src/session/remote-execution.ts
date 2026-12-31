import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import * as K from "yoke-wire/kernel/bindings";
import { AgentSession } from "yoke-wire/kernel/machines";
import { events, snapshot, type RemoteToolset } from "yoke-wire/protocol/device";
import type { Host, HostSessionHandle } from "yoke-wire/protocol/host";
import { libraryRecordOwner, type LibraryRecordOwner } from "yoke-wire/protocol/library";
import type { RateLimitSnapshot, SessionConfig, SessionState } from "yoke-wire/protocol/session";

const actions = K.AGENT_ACTIONS.split("/");
type Entry = {
  s: HostSessionHandle;
  account?: string;
  machine: AgentSession;
  recordOwner?: LibraryRecordOwner;
};

type Options = {
  environment(config: SessionConfig, account?: string): Record<string, string> | undefined;
  onRestore?(id: string, session: HostSessionHandle, current: () => boolean): void;
  onQuota?(limits: RateLimitSnapshot): void;
  notify(method: "event", payload: unknown): void;
  call(
    method: "tool" | "surface_tool",
    payload: { id: string; name: string; grantId?: string; args: unknown },
  ): Promise<string>;
};

// Socket-connected and co-located executors apply the same turn protocol.
export class RemoteExecutionSessions {
  private readonly sessions = new Map<string, Entry>();
  constructor(
    private base: string,
    private host: Host,
    private options: Options,
  ) {}

  get(id: string) {
    return this.sessions.get(id);
  }

  values() {
    return this.sessions.values();
  }

  close() {
    for (const id of this.sessions.keys()) this.destroy(id);
  }
  private destroy(id: string) {
    const entry = this.sessions.get(id);
    if (!entry || entry.machine.step(K.AGENT_DESTROY) !== K.AGENT_DESTROY) return;
    this.sessions.delete(id);
    entry.s.removeAllListeners();
    this.host.destroySession(id);
  }

  handle(method: "restore" | "restore_task" | "action" | "destroy", data: unknown) {
    const {
      id,
      state,
      account,
      action,
      args,
      recordOwner: rawOwner,
    } = data as {
      id: string;
      state: SessionState;
      account?: string;
      action: string;
      args: unknown[];
      recordOwner?: unknown;
    };
    const recordOwner = libraryRecordOwner.optional().parse(rawOwner);
    switch (method) {
      case "destroy":
        return this.destroy(id);
      case "restore_task":
      case "restore": {
        const machine = this.sessions.get(id)?.machine ?? new AgentSession();
        const effect = machine.step(
          K.AGENT_RESTORE,
          Number(method === "restore_task"),
          Number(!!state.config.task),
          Number(!!state.usage && typeof state.usage === "object" && !Array.isArray(state.usage)),
        );
        if (effect === K.AGENT_IGNORE) return;
        if (effect !== K.AGENT_RESTORE) throw Error("Invalid task session");
        state.config.providerEnv = this.options.environment(state.config, account);
        const s = this.host.restoreSession(id, state);
        const entry: Entry = { s, account, machine, recordOwner };
        this.sessions.set(id, entry);
        this.options.onRestore?.(id, s, () => this.sessions.get(id) === entry);
        for (const name of events)
          s.on(name, (...args: unknown[]) => this.publishEvent(id, entry, name, args));
        if (this.options.onQuota) s.on("quota", (limits) => this.options.onQuota?.(limits));
        return;
      }
      case "action": {
        const entry = this.sessions.get(id);
        if (!entry) throw Error("No such session");
        return this.action(id, entry, action, args);
      }
    }
  }

  private publishEvent(
    id: string,
    entry: Entry,
    name?: (typeof events)[number],
    args?: unknown[],
    reply?: { generation: number; command: number; interruptFailed: boolean },
  ) {
    const { s, machine } = entry;
    const kind = name === "event" && (args?.[0] as { kind?: string })?.kind;
    const event = reply
      ? K.AGENT_REPLY
      : name === "runState" || kind === "result" || kind === "error"
        ? K.AGENT_SETTLED
        : K.AGENT_STATUS;
    const effect = machine.step(
      event,
      reply?.generation ?? machine.generation,
      Number(s.isRunning),
      reply?.interruptFailed ? 0 : Number(s.interruptPending ?? -1),
      reply?.command,
    );
    if (effect !== K.AGENT_EMIT) return;
    // A task that ends during an agy turn becomes due on its terminal
    // snapshot, without a separate wakeDue event.
    const wake = name === "wakeDue" || s.wakeDue ? s.takeWake?.() : undefined;
    const status = snapshot(s);
    status.running = !!machine.running;
    status.interruptPending = !!machine.interrupting;
    status.canSteer &&= !status.interruptPending;
    this.options.notify("event", { id, name, args, turn: machine.turn || undefined, status, wake });
  }
  private prompt(text: string, files: Record<string, string>, owner?: LibraryRecordOwner) {
    for (const [source, data] of Object.entries(files)) {
      const name = path.win32.basename(source);
      if (!/^\d+-[a-z0-9]+\.[\w-]+$/.test(name)) throw Error("Invalid upload");
      const dir = owner
        ? path.join(this.base, "uploads", owner.libraryId)
        : path.join(this.base, "uploads");
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, name);
      if (owner) {
        const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
        const bytes = Buffer.from(data, "base64");
        if (stat) {
          if (!stat.isFile() || stat.nlink !== 1 || !fs.readFileSync(dest).equals(bytes))
            throw Error("Invalid library attachment");
        } else fs.writeFileSync(dest, bytes, { mode: 0o600, flag: "wx" });
      } else fs.writeFileSync(dest, Buffer.from(data, "base64"), { mode: 0o600 });
      text = text.replaceAll(source, () => dest);
    }
    return text;
  }
  private async action(id: string, entry: Entry, action: string, args: unknown[]) {
    const { s, account, machine, recordOwner } = entry;
    const [v, b, c] = args;
    const command = actions.indexOf(action);
    let effect: number;
    switch (command) {
      case K.AGENT_SEND:
        if (typeof v !== "string") throw Error("Missing prompt");
        if (b != null && (typeof b !== "object" || Array.isArray(b)))
          throw Error("Invalid uploads");
        effect = machine.step(command, typeof c === "number" && Number.isSafeInteger(c) ? c : 0);
        break;
      case K.AGENT_STEER:
        effect = machine.step(
          command,
          Number(String(v).trim() === "/compact"),
          Number(!s.steer || s.canSteer === false),
        );
        break;
      case K.AGENT_INTERRUPT:
        effect = machine.step(command, Number(!s.interrupt));
        break;
      default:
        effect = machine.step(command);
    }
    const reply = {
      generation: machine.generation,
      command,
      interruptFailed: effect === K.AGENT_INTERRUPT,
    };
    try {
      switch (effect) {
        case K.AGENT_BUSY:
          throw Error("Session is busy");
        case K.AGENT_INVALID_TURN:
          throw Error("Invalid turn");
        case K.AGENT_FALSE:
          return false;
        case K.AGENT_TRUE:
          return true;
        case K.AGENT_SEND:
          return await s.send(
            this.prompt(String(v), (b ?? {}) as Record<string, string>, recordOwner),
          );
        case K.AGENT_STEER:
          return await s.steer?.(
            this.prompt(String(v), (c ?? {}) as Record<string, string>, recordOwner),
            String(b),
          );
        case K.AGENT_ABORT:
          return s.abort(v === "restart" ? "restart" : "user");
        case K.AGENT_SESSION_ID:
          s.sessionId = v as string | null;
          return;
        case K.AGENT_USAGE:
          s.usage = v as SessionState["usage"];
          return;
        case K.AGENT_MODEL:
          s.setModel?.(String(v), (b as string) || undefined, !!c);
          s.setProviderEnv?.(
            this.options.environment({ ...s.getState().config, model: String(v) }, account),
          );
          return;
        case K.AGENT_EFFORT:
          return s.setEffort?.(String(v));
        case K.AGENT_FAST:
          return s.setFastMode?.(!!v);
        case K.AGENT_GOAL:
          return s.setGoal?.(v as string | null);
        case K.AGENT_INTERRUPT: {
          const ok = await s.interrupt?.();
          reply.interruptFailed = !ok;
          return ok;
        }
        case K.AGENT_STOP_TASK:
          return await s.stopTask?.(String(v));
        case K.AGENT_CANCEL_WAKE:
          return s.cancelWake?.();
        case K.AGENT_CONTEXT:
          return await s.getContextUsage?.();
        case K.AGENT_INFO:
          return await s.getUsageInfo?.();
        case K.AGENT_TOOLS: {
          const t = v as RemoteToolset | null;
          s.setPanelTools?.(
            t && {
              ...t,
              tools: t.tools.map(({ schema, ...tool }) => ({
                ...tool,
                shape: (z.fromJSONSchema(schema) as z.ZodObject).shape,
                handler: (args) =>
                  this.options.call(tool.transient ? "surface_tool" : "tool", {
                    id,
                    name: tool.name,
                    grantId: tool.grantId,
                    args,
                  }),
              })),
            },
          );
          return;
        }
        default:
          throw Error("Unsupported session action");
      }
    } finally {
      if (effect >= 0) this.publishEvent(id, entry, undefined, undefined, reply);
    }
  }
}
