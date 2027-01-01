import { fingerprintRunProgress, type FingerprintProgressListener } from "yoke-wire/protocol/usage";
import type { LibraryDevice } from "yoke-wire/protocol/library";
import { usageDelivery, type UsageDelivery } from "yoke-wire/protocol/usage";
import {
  pluginEventEnvelope,
  type PluginNodeRequest,
  type PluginScope,
} from "yoke-wire/protocol/plugin";
import { maxWindow } from "yoke-wire/kernel/bindings";
import type { IceProvider } from "yoke-wire/transport/signal";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { sharedFolders } from "yoke-wire/protocol/shares";
import { backendForModel } from "yoke-wire/presets";
import type { Host, HostSessionHandle } from "yoke-wire/protocol/host";
import type { SessionConfig, SessionState, StreamEvent } from "yoke-wire/protocol/session";
import type { PanelToolset } from "yoke-wire/protocol/panel-tools";
import { withToolAccess } from "./permissions/tool-access";

import {
  serializeTools,
  metrics,
  modelOption,
  type QuotaEntry,
  type Wake,
  type DeviceSettings,
  type RemoteDevice,
  type snapshot,
  events,
} from "yoke-wire/protocol/device";
import { mergeLocalCommands } from "./workspace/commands";
import { Channel, DeviceUnavailable } from "yoke-wire/protocol/channel";
import type { SurfaceRouter } from "./surface/router";
import { NodeSync, type PersistNodeMessage } from "./workspace/node-sync";
import type { SurfaceLanReply, SurfaceSnapshotReply } from "yoke-wire/protocol/surface";
import { rtcResponse, type RtcEndpoint } from "yoke-wire/protocol/transfer";
import { lostReply, mediaSdp } from "yoke-wire/transport/signal";

const surfaceMediaResponse = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("description"), sdp: mediaSdp }),
  z.strictObject({ op: z.literal("ok") }),
  lostReply,
]);

export class RemoteHost implements Host, RemoteDevice {
  ice?: IceProvider;
  libraryId?: string;
  libraryExecution = false;
  onLibraryRequest?: (
    method: "library_execute" | "library_surface_call" | "library_permission" | "library_ice",
    payload: unknown,
  ) => unknown;
  onLibraryUsage?: (entry: UsageDelivery) => unknown;
  private readonly relays = new Map<string, (method: string, payload: unknown) => unknown>();
  onTaskSearch?: (raw: unknown) => Promise<string> | void;
  onLibrary?: (payload: unknown) => boolean;
  onPluginEvent?: Host["onPluginEvent"];
  private ready = false;
  commands = mergeLocalCommands([]);
  readonly type = "remote" as const;
  private sessions = new Map<string, RemoteSession>();
  private restorePending = false;
  readonly channel: Channel;
  private surfaces?: SurfaceRouter;
  private surfaceConnection?: ReturnType<SurfaceRouter["connectDevice"]>;
  private sync?: NodeSync;
  settings: DeviceSettings = { accounts: [], defaultAccount: null, projects: {}, quota: [] };
  constructor(
    readonly id: string,
    public label: string,
    public readUploads:
      ((paths: string[], restoredPrompt?: string) => Record<string, string>) | undefined,
    changed: () => void,
    private readonly relayTransport?: Pick<Channel, "call" | "notify" | "connected">,
  ) {
    this.channel = new Channel(
      (method, payload) => {
        if (method === "plugin_event") {
          if (!this.connected || !this.onPluginEvent) return false;
          const { scope, event } = pluginEventEnvelope.parse(payload);
          return this.onPluginEvent(scope, event);
        }
        if (method === "surface_lease_ended") {
          const target = z
            .object({ hostId: z.literal(this.id), surfaceId: z.string(), leaseId: z.string() })
            .parse(payload);
          if (!this.surfaceConnection || !this.channel.connected) throw Error("No surface");
          this.surfaceConnection.endLease(target.surfaceId, target.leaseId);
          return "ok";
        }
        if (method === "node_sync_available") {
          this.sync?.available();
          return;
        }
        if (
          method === "surface_register" ||
          method === "surface_input_receipt" ||
          method === "surface_frame" ||
          method === "surface_overlay"
        ) {
          if (!this.surfaces || !this.channel.connected) return;
          if (method === "surface_register" && !this.surfaceConnection) {
            this.surfaceConnection = this.surfaces.connectDevice({
              hostId: this.id,
              notify: (message) => this.channel.notify(message.type, message),
              grant: (message) => this.channel.call<void>(message.type, message, 32000),
              snapshot: (message) =>
                this.channel.call<SurfaceSnapshotReply>(message.type, message, 10000),
              lan: (message) => this.channel.call<SurfaceLanReply>(message.type, message, 8000),
              agent: (message) => this.channel.call(message.type, message, 30000),
              close: () => this.channel.disconnect(),
            });
          }
          this.surfaceConnection?.receive({
            ...z.record(z.string(), z.unknown()).parse(payload),
            type: method,
          });
          return;
        }
        if (method === "use_search" && this.onTaskSearch) return this.onTaskSearch(payload);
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
          const data = payload as DeviceSettings & {
            library?: unknown;
            libraryExecution?: unknown;
          };
          const libraryId = z.uuid().optional().parse(data.library);
          const subscribe =
            libraryId && this.onLibrary && (!this.ready || libraryId !== this.libraryId);
          this.settings = {
            plugins: data.plugins === 1 ? 1 : undefined,
            pdfImages: data.pdfImages === true ? true : undefined,
            taskChat: data.taskChat === true ? true : undefined,
            codexOnly: data.codexOnly === true ? true : undefined,
            peerPool: data.peerPool === 1 ? 1 : undefined,
            transferWindow:
              data.peerPool === 1 && data.transferWindow === maxWindow ? maxWindow : undefined,
            peerMedia: data.peerMedia === true ? true : undefined,
            shares: sharedFolders.safeParse(data.shares).data,
            metrics: metrics.safeParse(data.metrics).data,
            accounts: z.array(z.string()).parse(data.accounts),
            defaultAccount: z.string().nullable().parse(data.defaultAccount),
            projects: z
              .object({ model: z.string().optional(), effort: z.string().optional() })
              .parse(data.projects),
            quota: z.array(z.unknown()).parse(data.quota) as QuotaEntry[],
            models: z.array(modelOption).max(maxNodeModels).safeParse(data.models).data,
          };
          // Channel sends the settings ACK before dispatch. Restore only
          // after it, so a large project cannot fill the registration queue.
          if (this.restorePending) {
            for (const session of this.sessions.values()) session.restore();
            this.restorePending = false;
          }
          this.libraryId = libraryId;
          this.libraryExecution = !!libraryId && data.libraryExecution === 1;
          this.ready = !subscribe;
          if (subscribe) this.channel.notify("subscribe_library", { id: libraryId });
          changed();
          return;
        }
        if (
          method === "library_execute" ||
          method === "library_surface_call" ||
          method === "library_permission" ||
          method === "library_ice"
        )
          return this.onLibraryRequest?.(method, payload);
        return this.receiveSession(method, payload);
      },
      (online, reset) => {
        if (!online) {
          const surface = this.surfaceConnection;
          this.surfaceConnection = undefined;
          surface?.disconnect();
          for (const session of this.sessions.values()) session.emit("deviceOffline");
          this.sync?.disconnect();
          this.fingerprintProgress.clear();
        }
        this.ready = false;
        // A replayed snapshot can precede this connection's settings and subscription.
        this.libraryId = undefined;
        this.libraryExecution = false;
        if (online && reset) this.restorePending = true;
        changed();
      },
    );
  }
  private readonly fingerprintProgress = new Map<string, FingerprintProgressListener>();

  watchFingerprint(runId: string, onProgress: FingerprintProgressListener) {
    this.fingerprintProgress.set(runId, onProgress);
    return () => {
      if (this.fingerprintProgress.get(runId) === onProgress)
        this.fingerprintProgress.delete(runId);
    };
  }

  receiveSession(method: string, payload: unknown): unknown {
    if (method === "fingerprint_progress") {
      const { runId, progress } = fingerprintRunProgress.parse(payload);
      this.fingerprintProgress.get(runId)?.(progress);
      return;
    }
    const relay = this.relays.get(
      (payload as { id?: string; agentId?: string })?.[
        method === "node_sync_usage" ? "agentId" : "id"
      ] ?? "",
    );
    if (relay) return relay(method, payload);
    if (method === "node_sync_usage") {
      const entry = usageDelivery.parse(payload);
      const { agentId, turn, pricing } = entry;
      const session = this.sessions.get(agentId);
      if (!session) return this.onLibraryUsage?.(entry) ?? { id: turn.id, status: "gone" };
      let stored = false;
      session.emit("turnTelemetry", turn, pricing, () => {
        stored = true;
      });
      return { id: turn.id, status: stored ? "saved" : "retry" };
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
    if (method === "tool" || method === "surface_tool") {
      const tools = s.tools;
      const tool = tools?.tools.find((t) => t.name === name);
      if (
        !tool ||
        s.grantPending ||
        !!tool.transient !== (method === "surface_tool") ||
        (tool.transient &&
          (!tool.grantId || (payload as { grantId?: unknown }).grantId !== tool.grantId))
      )
        throw Error("Tool unavailable");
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
  }
  attachRelay(id: string, receive: (method: string, payload: unknown) => unknown) {
    if (this.sessions.has(id) || this.relays.has(id)) throw Error("Session already exists");
    this.relays.set(id, receive);
    return () => this.relays.delete(id);
  }
  updateRelay(device?: LibraryDevice) {
    if (!this.relayTransport) throw Error("Missing relay transport");
    const wasOnline = this.ready;
    this.ready = !!device;
    if (device) {
      const { id: _hostId, label, ...settings } = device;
      this.label = label;
      this.settings = { ...settings, quota: [] };
      if (!wasOnline) for (const session of this.sessions.values()) session.restore();
    } else if (wasOnline) {
      this.fingerprintProgress.clear();
      for (const session of this.sessions.values()) session.emit("deviceOffline");
    }
  }
  get sessionChannel() {
    return this.relayTransport ?? this.channel;
  }
  attachSurfaces(router: SurfaceRouter, persist: PersistNodeMessage) {
    this.surfaces = router;
    this.sync = new NodeSync(
      this.id,
      (method, payload) => this.channel.call(method, payload, 15000),
      persist,
    );
  }

  surfacePeer() {
    if (this.settings.peerPool !== 1 || !this.connected || !this.ice) return;
    const allowMedia = this.settings.peerMedia === true;
    return {
      device: this,
      ice: this.ice,
      ...(allowMedia ? { media: true as const } : {}),
      pool: (async (owner, command) => {
        const reply = await this.request("surface_peer_pool", { owner, command });
        return (
          allowMedia && command.op === "offer" && command.media ? surfaceMediaResponse : rtcResponse
        ).parse(reply);
      }) satisfies NonNullable<RtcEndpoint["pool"]>,
    };
  }
  hasStarted(id: string) {
    return !!this.sessions.get(id)?.started;
  }
  get connected() {
    return this.ready && this.sessionChannel.connected;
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
  notify(method: string, payload: unknown) {
    this.sessionChannel.notify(method, payload);
  }
  request<T>(method: string, payload: unknown, timeoutMs = 15000): Promise<T> {
    if (!this.connected) return Promise.reject(new DeviceUnavailable(503));
    return this.sessionChannel.call<T>(method, payload, timeoutMs);
  }
  pluginRequest(scope: PluginScope, request: PluginNodeRequest) {
    if (this.settings.plugins !== 1) throw Error("Device does not support project plugins");
    if (!this.connected) throw new DeviceUnavailable(503);
    return this.channel.call("plugin_rpc", { scope, request }, 60_000);
  }
  createSession(id: string, config: SessionConfig, account?: string, workspaceId?: string) {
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
      workspaceId,
    );
  }
  restoreSession(id: string, state: SessionState, account?: string, workspaceId?: string) {
    if (this.relays.has(id)) throw Error("Session already exists");
    const s = new RemoteSession(this, id, state, account, workspaceId);
    this.sessions.set(id, s);
    if (this.connected) s.restore();
    return s;
  }
  destroySession(id: string) {
    this.sessions.delete(id);
    this.sessionChannel.notify("destroy", { id });
  }
  restoreWorkspace(id: string) {
    if (!this.connected) return;
    for (const session of this.sessions.values()) if (session.workspaceId === id) session.restore();
  }
}

class RemoteSession extends EventEmitter implements HostSessionHandle {
  tools: PanelToolset | null = null;
  current?: ReturnType<typeof snapshot>;
  readonly due: NonNullable<Wake>[] = [];
  started = false;
  private sending = false;
  private pluginScope?: PluginScope;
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
    readonly workspaceId?: string,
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
    this.host.sessionChannel.notify(this.state.config.task ? "restore_task" : "restore", {
      id: this.id,
      state: this.state.config.task
        ? { ...this.state, config: { ...this.state.config, cwd: "" } }
        : this.state,
      account: this.account,
      workspaceId: this.workspaceId,
    });
    if (this.tools) this.setPanelTools(this.tools);
    if (this.pluginScope) this.setPluginScope(this.pluginScope);
    if (uncertain)
      this.emit("event", {
        kind: "error",
        content: "Device restarted. Check the result before retrying.",
      });
  }
  setPluginScope(scope?: PluginScope) {
    const previous = this.pluginScope;
    this.pluginScope = scope;
    if (this.host.sessionChannel.connected && (scope || previous))
      this.host.sessionChannel.notify("plugin_scope", { id: this.id, scope });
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
  get nativeSteer() {
    if (this.current?.nativeSteer !== undefined) return this.current.nativeSteer;
    if (this.current?.canSteer) return true;
    if (this.state.config.backend) return this.state.config.backend === "codex";
    return !!this.state.config.model && backendForModel(this.state.config.model) === "codex";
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
    this.host.sessionChannel.notify("action", { id: this.id, action, args });
  }
  private call<T>(action: string, ...args: unknown[]) {
    return this.host.sessionChannel.call<T>("action", { id: this.id, action, args });
  }
  private attachments(prompt: string, imageUrls?: string[]) {
    return (
      this.host.readUploads?.(
        (imageUrls ?? []).map((url) => "/" + url),
        imageUrls === undefined ? prompt : undefined,
      ) ?? {}
    );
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
import { maxNodeModels } from "yoke-wire/protocol/harness";
