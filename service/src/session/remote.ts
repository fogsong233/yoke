import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Host, HostSessionHandle } from "./host";
import type { SessionConfig, SessionState, StreamEvent } from "./claude";
import type { PanelToolset } from "../project/tools";
import { withToolAccess } from "../project/tool-access";
import type { ProjectsConfig } from "../config/config";
import type { QuotaEntry } from "../server/quota";
import { mergeLocalCommands } from "../server/commands";
import { Channel, DeviceUnavailable } from "./channel";

function serializeTools({ instructions, workerReporting, tools }: PanelToolset) {
  return {
    instructions,
    workerReporting,
    tools: tools.map(({ name, description, shape, subagentRefusal }) => ({
      name,
      description,
      subagentRefusal,
      schema: z.toJSONSchema(z.object(shape)),
    })),
  };
}

export type RemoteToolset = ReturnType<typeof serializeTools>;

export const events = [
  "event",
  "commands",
  "rateLimit",
  "steered",
  "unread",
  "backgroundTasks",
  "wake",
  "wakeDue",
  "runState",
  "activity",
  "context",
  "unhandled",
] as const;
export function snapshot(s: HostSessionHandle) {
  const state = s.getState();
  return {
    state: { ...state, config: { ...state.config, providerEnv: undefined } },
    running: s.isRunning,
    runState: s.runState,
    canSteer: !!s.steer && s.canSteer !== false,
    background: s.backgroundTaskList,
    wake: s.wake,
    wakeDue: s.wakeDue,
    effort: s.effectiveEffort,
    next: s.nextTurnOptions,
    pending: s.optionsPending,
    interruptPending: s.interruptPending,
  };
}
type Wake = ReturnType<NonNullable<HostSessionHandle["takeWake"]>>;
const metrics = z
  .object({
    cpuUsage: z.number().min(0).max(100),
    memUsed: z.int().nonnegative(),
    memTotal: z.int().positive(),
  })
  .refine((m) => m.memUsed <= m.memTotal);
export type DeviceSettings = {
  metrics?: z.infer<typeof metrics>;
  accounts: string[];
  defaultAccount: string | null;
  projects: ProjectsConfig;
  quota: QuotaEntry[];
};
export class RemoteHost implements Host {
  libraryId?: string;
  onLibrary?: (payload: unknown) => boolean;
  private ready = false;
  readUploads?: (paths: string[]) => Record<string, string>;
  commands = mergeLocalCommands([]);
  readonly type = "remote" as const;
  private sessions = new Map<string, RemoteSession>();
  readonly channel: Channel;
  settings: DeviceSettings = { accounts: [], defaultAccount: null, projects: {}, quota: [] };
  constructor(
    readonly id: string,
    public label: string,
    readonly uploads: string,
    changed: () => void,
  ) {
    this.channel = new Channel(
      (method, payload) => {
        if (method === "library_event") {
          if (
            this.channel.connected &&
            this.libraryId &&
            this.onLibrary?.(payload) &&
            !this.ready
          ) {
            this.ready = true;
            changed();
          }
          return;
        }
        if (method === "settings") {
          const data = payload as DeviceSettings & { library?: unknown };
          const libraryId = z.uuid().optional().parse(data.library);
          const subscribe =
            libraryId && this.onLibrary && (!this.ready || libraryId !== this.libraryId);
          this.settings = {
            metrics: metrics.safeParse(data.metrics).data,
            accounts: z.array(z.string()).parse(data.accounts),
            defaultAccount: z.string().nullable().parse(data.defaultAccount),
            projects: z
              .object({ model: z.string().optional(), effort: z.string().optional() })
              .parse(data.projects),
            quota: z.array(z.unknown()).parse(data.quota) as QuotaEntry[],
          };
          this.libraryId = libraryId;
          this.ready = !subscribe;
          if (subscribe) this.channel.notify("subscribe_library", { id: libraryId });
          changed();
          return;
        }
        const { id, name, args, status, wake, turn } = payload as {
          id: string;
          turn?: number;
          name: (typeof events)[number];
          args: unknown[];
          status: ReturnType<typeof snapshot>;
          wake?: Wake;
        };
        const s = this.sessions.get(id);
        if (!s) throw Error("No such session");
        if (method === "tool") {
          const tools = s.tools;
          const tool = tools?.tools.find((t) => t.name === name);
          if (!tool || s.grantPending) throw Error("Tool unavailable");
          return withToolAccess(
            () => this.sessions.get(id) === s && s.tools === tools,
            () => tool.handler(z.object(tool.shape).parse(args)),
          );
        }
        if (method === "event") {
          if (status) {
            status.state.config = {
              ...s.state.config,
              providerEnv: undefined,
              panelInstructions: status.state.config.panelInstructions,
            };
            s.update(status, turn);
          }
          const aborted = s.wasAborted(turn);
          // Replayed acknowledgements can settle existing inputs and task cards only.
          if (aborted) {
            if (name === "wakeDue") return;
            if (name === "event" || name === "steered") {
              if (name === "steered" || (args[0] as StreamEvent)?.kind === "subagent_done")
                s.emit(name, args[0], true);
              return;
            }
          }
          if (wake && !aborted) s.due.push(wake);
          if (events.includes(name)) s.emit(name, ...args);
          if (wake && !aborted && name !== "wakeDue") s.emit("wakeDue");
        }
      },
      (online, reset) => {
        this.ready = false;
        // A replayed snapshot can precede this connection's settings and subscription.
        this.libraryId = undefined;
        if (online && reset) for (const s of this.sessions.values()) s.restore();
        changed();
      },
    );
  }
  hasStarted(id: string) {
    return !!this.sessions.get(id)?.started;
  }
  get connected() {
    return this.ready && this.channel.connected;
  }
  getInfo() {
    return {
      id: this.id,
      label: this.label,
      type: this.type,
      connected: this.connected,
      ...this.settings,
      metrics: this.connected ? this.settings.metrics : undefined,
      commands: this.commands,
    };
  }
  request<T>(method: string, payload: unknown): Promise<T> {
    if (!this.connected) return Promise.reject(new DeviceUnavailable(503));
    return this.channel.call<T>(method, payload, 15000);
  }
  createSession(id: string, config: SessionConfig, account?: string) {
    return this.restoreSession(
      id,
      {
        sessionId: null,
        config,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
          turns: 0,
          duration_ms: 0,
        },
      },
      account,
    );
  }
  restoreSession(id: string, state: SessionState, account?: string) {
    const s = new RemoteSession(this, id, state, account);
    this.sessions.set(id, s);
    if (this.connected) s.restore();
    return s;
  }
  destroySession(id: string) {
    this.sessions.delete(id);
    this.channel.notify("destroy", { id });
  }
}

class RemoteSession extends EventEmitter implements HostSessionHandle {
  tools: PanelToolset | null = null;
  current?: ReturnType<typeof snapshot>;
  readonly due: NonNullable<Wake>[] = [];
  started = false;
  private sending = false;
  private turn = 0;
  private abortedTurn?: number;
  wasAborted(turn?: number) {
    return turn !== undefined && turn === this.abortedTurn;
  }
  update(status: ReturnType<typeof snapshot>, turn?: number) {
    this.current = status;
    this.state = status.state;
    if (turn === this.turn) this.sending = false;
  }
  constructor(
    private host: RemoteHost,
    private id: string,
    public state: SessionState,
    private account?: string,
  ) {
    super();
    delete state.config.providerEnv;
  }
  restore() {
    this.emit("uncertain");
    const uncertain = this.isRunning;
    this.started = false;
    this.current = undefined;
    this.due.length = 0;
    this.turn++;
    this.sending = false;
    this.emit("activity", null);
    this.emit("runState", "idle");
    this.host.channel.notify("restore", { id: this.id, state: this.state, account: this.account });
    if (this.tools) this.setPanelTools(this.tools);
    if (uncertain)
      this.emit("event", {
        kind: "error",
        content: "Device restarted. Check the result before retrying.",
      });
  }
  getState() {
    return this.state;
  }
  get sessionId() {
    return this.state.sessionId;
  }
  set sessionId(value) {
    this.state.sessionId = value;
    this.notify("sessionId", value);
  }
  get usage() {
    return this.state.usage;
  }
  set usage(value) {
    this.state.usage = value;
    this.notify("usage", value);
  }
  get isRunning() {
    return this.sending || !!this.current?.running;
  }
  get runState() {
    return this.current?.runState;
  }
  get canSteer() {
    return this.current?.canSteer ?? false;
  }
  get backgroundTaskList() {
    return this.current?.background;
  }
  get wake() {
    return this.current?.wake;
  }
  get wakeDue() {
    return this.due.length > 0;
  }
  get effectiveEffort() {
    return this.current?.effort;
  }
  get nextTurnOptions() {
    return this.current?.next;
  }
  get optionsPending() {
    return this.current?.pending;
  }
  get interruptPending() {
    return this.current?.interruptPending;
  }
  takeWake() {
    return this.due.shift() ?? null;
  }
  private notify(action: string, ...args: unknown[]) {
    this.host.channel.notify("action", { id: this.id, action, args });
  }
  private call<T>(action: string, ...args: unknown[]) {
    return this.host.channel.call<T>("action", { id: this.id, action, args });
  }
  private attachments(prompt: string, imageUrls?: string[]) {
    const files: Record<string, string> = {};
    if (this.host.readUploads)
      return this.host.readUploads((imageUrls ?? []).map((url) => "/" + url));
    // Only restored self-hosted retries lack the original image list.
    const paths = imageUrls
      ? imageUrls.map((url) => path.join(this.host.uploads, path.basename(url)))
      : prompt.startsWith("[User attached image(s).")
        ? prompt.split("]\n\n", 1)[0].split("\n").slice(1)
        : [];
    for (const file of paths) {
      if (
        path.dirname(file) !== this.host.uploads ||
        !/^\d+-[a-z0-9]+\.[\w-]+$/.test(path.basename(file))
      )
        continue;
      files[file] = fs.readFileSync(file).toString("base64");
    }
    return files;
  }
  async send(prompt: string, imageUrls?: string[]) {
    this.started = true;
    const turn = ++this.turn;
    this.sending = true;
    try {
      await this.call("send", prompt, this.attachments(prompt, imageUrls), turn);
    } catch (e) {
      if (turn === this.turn) throw e;
    } finally {
      if (turn === this.turn) {
        this.sending = false;
        if (!this.isRunning) this.emit("runState", this.runState ?? "idle");
      }
    }
  }
  async steer(prompt: string, id: string, imageUrls: string[] = []) {
    return this.call<boolean>("steer", prompt, id, this.attachments(prompt, imageUrls));
  }
  abort(by?: "user" | "restart") {
    this.abortedTurn = this.turn;
    this.due.length = 0;
    this.notify("abort", by);
  }
  interrupt() {
    return this.call<boolean>("interrupt");
  }
  stopTask(id: string) {
    return this.call<void>("stopTask", id);
  }
  getContextUsage() {
    return this.call<Record<string, unknown> | null>("context");
  }
  getUsageInfo() {
    return this.call<Record<string, unknown> | null>("info");
  }
  cancelWake() {
    if (!this.wake) return "No wake-up to cancel";
    this.notify("cancelWake");
    return null;
  }
  setEffort(level: string) {
    this.state.config.effort = level;
    this.notify("effort", level);
  }
  setFastMode(on: boolean) {
    this.state.config.fast = on;
    this.notify("fast", on);
  }
  setGoal(goal: string | null) {
    this.state.config.goal = goal ?? undefined;
    this.notify("goal", goal);
  }
  setModel(model: string, effort: string | undefined, fast: boolean) {
    Object.assign(this.state.config, { model, effort, fast });
    this.notify("model", model, effort, fast);
  }
  grantPending = false;
  setPanelTools(tools: PanelToolset | null) {
    const regrant =
      tools?.workerReporting && (this.grantPending || this.tools?.workerReporting === false);
    this.tools = tools;
    this.grantPending = !!regrant;
    const serialized = tools && serializeTools(tools);
    if (!regrant) return this.notify("tools", serialized);
    // Replayed calls from the old grant precede the device's acknowledgement.
    void this.call<void>("tools", serialized).then(
      () => {
        if (this.tools === tools) this.grantPending = false;
      },
      () => {},
    );
  }
}
