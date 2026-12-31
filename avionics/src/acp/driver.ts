import { AcpConnection, ACP_PROTOCOL_VERSION } from "./connection";
import { AcpPermissions, answerClientRequest } from "./permissions";
import { isToolActive } from "../turn-state";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { bridgeMcpServers, type McpBridge } from "../mcp/bridge";
import { configureSession, openSessionSpec, snapshotSpec } from "../session-spec";
import { proxyEnv, type ProxySetting } from "../proxy";
import { asRecord, errorMessage, type Transport } from "../transport/json-rpc";
import { spawnJsonRpc } from "../platform/json-rpc-process";
import { BaseTurnHandle, type Driver, type DriverLaunchOptions, type Session } from "../session";
import { idleTimeoutMessage, turnIdleTimeout } from "../turn-watchdog";
import type {
  Attachment,
  CommandDescriptor,
  ContextUsage,
  DriverCapabilities,
  DriverId,
  McpServerSpec,
  ModelDescriptor,
  SessionPatch,
  SessionRuntimeState,
  SessionSnapshot,
  SessionSpec,
  TurnInput,
  UsageStats,
  AvionicsEvent,
} from "../types";

const STARTUP_TIMEOUT = 30_000;
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export const EMPTY_USAGE: UsageStats = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
  durationMs: 0,
};

export interface AcpDriverSpec {
  readonly id: DriverId;
  readonly command: string;
  readonly args?: readonly string[];
  readonly capabilities: DriverCapabilities;
  readonly env?: Readonly<Record<string, string>>;
  readonly proxy?: ProxySetting;
  readonly models?: readonly ModelDescriptor[];
  readonly resumeMethod?: "session/load" | "session/resume";
  readonly startupTimeoutMs?: number;
  readonly interruptTimeoutMs?: number;
  readonly connect?: (process: {
    command: string;
    args: readonly string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  }) => Transport;
}

function entries(values: Readonly<Record<string, string>> | undefined) {
  return Object.entries(values ?? {}).map(([name, value]) => ({ name, value }));
}

function mcpParams(servers: Readonly<Record<string, McpServerSpec>>) {
  return Object.entries(servers).map(([name, server]) => {
    switch (server.transport) {
      case "http":
        return { name, type: "http", url: server.url, headers: entries(server.headers) };
      case "stdio":
        return { name, command: server.command, args: server.args ?? [], env: entries(server.env) };
      case "in_process":
        throw new Error("ACP requires an HTTP or stdio MCP transport");
    }
  });
}

async function attachmentContent(attachment: Attachment, signal: AbortSignal) {
  if (attachment.kind === "file") {
    return {
      type: "resource_link",
      name: attachment.name ?? attachment.path,
      uri: pathToFileURL(attachment.path).href,
      mimeType: attachment.mimeType,
    };
  }
  const mimeType = attachment.mimeType ?? IMAGE_TYPES[extname(attachment.path).toLowerCase()];
  if (!mimeType) throw new Error(`Unknown image type for ${attachment.path}`);
  const data = await readFile(attachment.path, { signal });
  return { type: "image", mimeType, data: data.toString("base64") };
}

interface RunningTurn {
  handle: BaseTurnHandle;
  spec: SessionSpec;
  startedAt: number;
  interrupted: boolean;
  prompting: boolean;
  permissions?: AcpPermissions;
  controller: AbortController;
  timer?: NodeJS.Timeout;
  /** The idle watchdog stopped this turn. */
  stalled?: number;
}

class AcpSession implements Session {
  private readonly localId = randomUUID();
  private readonly events = new Set<(event: AvionicsEvent) => void>();
  private process?: Transport;
  private rpc?: AcpConnection;
  private bridge?: McpBridge;
  private opening?: Promise<void>;
  private stopping?: Promise<void>;
  private lifecycle = new AbortController();
  private turn?: RunningTurn;
  private ended = false;
  private reconnect = false;
  private commandsList: CommandDescriptor[] = [];
  private startupCommands?: Record<string, unknown>;
  private context?: ContextUsage;
  private configOptions: Record<string, unknown>[] = [];
  private appliedSpec?: SessionSpec;
  private imageSupported = false;
  private version?: string;
  private starts = 0;
  private sessionId: string | null;
  private usage: UsageStats;
  private opaque?: SessionSnapshot["opaque"];

  constructor(
    private readonly definition: AcpDriverSpec,
    private spec: SessionSpec,
    private readonly launch: DriverLaunchOptions,
    snapshot?: SessionSnapshot,
  ) {
    this.spec = openSessionSpec(spec, launch.mcpServers);
    this.sessionId = snapshot?.sessionId ?? null;
    this.usage = snapshot?.usage ?? EMPTY_USAGE;
    this.opaque = snapshot?.opaque;
  }

  get id() {
    return this.sessionId ?? this.localId;
  }

  get driver() {
    return this.definition.id;
  }

  get capabilities() {
    return this.definition.capabilities;
  }

  get startupEpoch() {
    return this.starts;
  }

  private start(spec: SessionSpec) {
    const { command, args = [], env, connect } = this.definition;
    const options = {
      command: this.launch.executable ?? command,
      args: [...args, ...(this.launch.args ?? [])],
      cwd: spec.cwd,
      env: proxyEnv(this.launch.proxy ?? this.definition.proxy, {
        ...process.env,
        ...env,
        ...this.launch.runtimeEnv,
        ...spec.env,
      }),
    };
    return (
      connect?.(options) ??
      spawnJsonRpc(options.command, options.args, { ...options, versioned: true })
    );
  }

  private async connect(signal: AbortSignal, spec: SessionSpec): Promise<void> {
    signal.throwIfAborted();
    this.startupCommands = undefined;
    const transport = this.start(spec);
    const rpc: AcpConnection = new AcpConnection(transport, {
      notification: (method, params) => {
        if (this.rpc === rpc && method === "session/update") this.update(params);
      },
      request: (method, params, connection) =>
        answerClientRequest(
          method,
          params,
          connection,
          this.rpc === rpc ? this.turn?.permissions : undefined,
        ),
      close: () => {
        queueMicrotask(() => {
          if (this.rpc === rpc) void this.disconnect();
        });
      },
    });
    this.process = transport;
    this.rpc = rpc;
    const timeout = this.definition.startupTimeoutMs ?? STARTUP_TIMEOUT;
    const request = { signal, timeoutMs: timeout };
    const init = await rpc.handshake(undefined, request);
    if (init?.protocolVersion !== ACP_PROTOCOL_VERSION)
      throw new Error("Unsupported ACP protocol version");
    this.version = init.agentInfo?.version;
    const advertised = init.agentCapabilities;
    this.imageSupported = advertised?.promptCapabilities?.image === true;
    const supported = this.capabilities.mcp.filter(
      (item) => item === "stdio" || (item === "http" && advertised?.mcpCapabilities?.http === true),
    );
    this.bridge = await bridgeMcpServers(spec.mcpServers ?? {}, supported, { signal });
    const params = {
      cwd: spec.cwd,
      mcpServers: mcpParams(this.bridge.servers),
      ...(spec.systemPrompt !== undefined && { systemPrompt: spec.systemPrompt }),
    };
    let session: Record<string, unknown>;
    if (this.sessionId) {
      const method =
        this.definition.resumeMethod ??
        (advertised?.sessionCapabilities?.resume ? "session/resume" : "session/load");
      if (
        !this.definition.resumeMethod &&
        method === "session/load" &&
        advertised?.loadSession !== true
      ) {
        throw new Error("ACP agent does not support session loading");
      }
      session = await rpc.request(method, { ...params, sessionId: this.sessionId }, request);
    } else {
      session = await rpc.request("session/new", params, request);
      if (typeof session?.sessionId !== "string" || !session.sessionId) {
        throw new Error("ACP agent returned no session id");
      }
      this.sessionId = session.sessionId;
    }
    if (this.startupCommands) this.update(this.startupCommands);
    this.startupCommands = undefined;
    this.configOptions = Array.isArray(session?.configOptions)
      ? session.configOptions.map(asRecord)
      : [];
    this.appliedSpec = undefined;
    await this.applyOptions(rpc, spec, signal);
    this.starts++;
  }

  private async applyOptions(
    rpc: AcpConnection,
    spec: SessionSpec,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.appliedSpec === spec) return;
    const request = { signal, timeoutMs: this.definition.startupTimeoutMs ?? STARTUP_TIMEOUT };
    for (const [category, value] of [
      ["model", spec.model],
      ["thought_level", spec.effort],
    ]) {
      const option = this.configOptions.find(
        (item) => item.category === category || item.id === category,
      );
      if (value !== undefined && typeof option?.id === "string" && option.currentValue !== value) {
        await rpc.request(
          "session/set_config_option",
          {
            sessionId: this.sessionId,
            configId: option.id,
            value,
          },
          request,
        );
        option.currentValue = value;
      }
    }
    signal.throwIfAborted();
    this.appliedSpec = spec;
  }

  ready(): Promise<void> {
    if (this.ended) return Promise.reject(new Error("ACP session is closed"));
    if (this.opening) return this.opening;
    const spec = this.turn?.spec ?? this.spec;
    const connected =
      this.rpc && !this.rpc.closed && (!this.reconnect || spec !== this.spec) ? this.rpc : null;
    if (connected && this.appliedSpec === spec) return Promise.resolve();
    if (!connected) this.reconnect = false;
    const start = async () => {
      if (connected) return this.applyOptions(connected, spec, this.lifecycle.signal);
      if (this.rpc || this.stopping) await this.disconnect();
      if (this.ended || this.turn?.controller.signal.aborted)
        throw new Error("ACP session stopped");
      const controller = new AbortController();
      this.lifecycle = controller;
      try {
        await this.connect(controller.signal, spec);
      } catch (error) {
        await this.disconnect();
        throw error;
      }
    };
    this.opening = start().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private disconnect(): Promise<void> {
    if (this.stopping) return this.stopping;
    const transport = this.process;
    const bridge = this.bridge;
    this.lifecycle.abort(new Error("ACP connection stopped"));
    this.rpc?.close();
    this.rpc = undefined;
    this.appliedSpec = undefined;
    this.process = undefined;
    this.bridge = undefined;
    this.stopping = Promise.allSettled([transport?.exited, bridge?.close()]).then(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  send(input: TurnInput): BaseTurnHandle {
    if (this.ended || this.turn)
      throw new Error(this.ended ? "ACP session is closed" : "Session is busy");
    const turn: RunningTurn = {
      handle: new BaseTurnHandle(input.inputId ?? randomUUID()),
      spec: this.spec,
      startedAt: Date.now(),
      interrupted: false,
      prompting: false,
      controller: new AbortController(),
    };
    this.turn = turn;
    void this.prompt(input, turn);
    return turn.handle;
  }

  private async prompt(input: TurnInput, turn: RunningTurn): Promise<void> {
    let event: AvionicsEvent;
    try {
      await this.ready();
      const signal = turn.controller.signal;
      signal.throwIfAborted();
      const idleMs = turnIdleTimeout(this.launch);
      turn.handle.watch(
        idleMs,
        () => {
          if (this.turn !== turn || turn.interrupted) return;
          turn.stalled = idleMs;
          void this.abort();
        },
        () => (turn.permissions?.requests.length ?? 0) > 0,
      );
      const attachments = input.attachments ?? [];
      if (
        attachments.some(
          (item) =>
            !this.capabilities.attachments.includes(item.kind) ||
            (item.kind === "image" && !this.imageSupported),
        )
      ) {
        throw new Error("The ACP harness does not support this attachment type");
      }
      const prompt = [
        { type: "text", text: input.text },
        ...(await Promise.all(attachments.map((item) => attachmentContent(item, signal)))),
      ];
      signal.throwIfAborted();
      turn.prompting = true;
      if (this.launch.approve) {
        turn.permissions = new AcpPermissions(
          this.driver,
          this.sessionId,
          this.launch.approve,
          (id) => {
            const tool = turn.handle.tool(id);
            return (
              tool && {
                done: !isToolActive(tool),
                sourceName: tool.sourceName,
                title: tool.toolName,
                rawInput: tool.rawInput,
              }
            );
          },
        );
      }
      const result = await this.rpc!.request<{
        stopReason?: string;
        usage?: Record<string, unknown>;
      }>("session/prompt", { sessionId: this.sessionId, prompt }, { signal });
      const count = (key: string) => Number(result?.usage?.[key]) || 0;
      this.usage = {
        ...this.usage,
        inputTokens: this.usage.inputTokens + count("inputTokens"),
        outputTokens: this.usage.outputTokens + count("outputTokens"),
        cacheReadTokens: this.usage.cacheReadTokens + count("cachedReadTokens"),
        cacheCreationTokens: this.usage.cacheCreationTokens + count("cachedWriteTokens"),
      };
      event = {
        kind: "result",
        content: "",
        interrupted: turn.interrupted || result?.stopReason === "cancelled",
        context: this.context,
        effort: turn.spec.effort,
      };
    } catch (error) {
      event =
        turn.stalled !== undefined
          ? { kind: "error", code: "timeout", content: idleTimeoutMessage(turn.stalled) }
          : turn.interrupted
            ? { kind: "result", content: "", interrupted: true }
            : { kind: "error", content: errorMessage(error) };
    }
    clearTimeout(turn.timer);
    turn.prompting = false;
    turn.permissions?.close();
    const cancelled = event.kind === "result" && event.interrupted;
    for (const tool of turn.handle.state().tools) {
      if (!isToolActive(tool)) continue;
      this.emit({
        kind: "tool_result",
        toolUseId: tool.toolUseId,
        content: cancelled ? "Interrupted" : "Tool did not finish",
        status: cancelled ? "cancelled" : "incomplete",
        isError: true,
        durationMs: tool.startedAt !== undefined ? Date.now() - tool.startedAt : undefined,
      });
    }
    this.usage = {
      ...this.usage,
      turns: this.usage.turns + 1,
      durationMs: this.usage.durationMs + Date.now() - turn.startedAt,
    };
    this.turn = undefined;
    turn.handle.emit(event);
    this.emit(event);
  }

  private update(params: Record<string, unknown>): void {
    const update = asRecord(params.update);
    if (params.sessionId !== this.sessionId) {
      if (!this.sessionId && update.sessionUpdate === "available_commands_update") {
        this.startupCommands = params;
      }
      return;
    }
    if (update.sessionUpdate === "available_commands_update") {
      this.commandsList = (Array.isArray(update.availableCommands) ? update.availableCommands : [])
        .map(asRecord)
        .flatMap((item) =>
          typeof item.name === "string"
            ? [
                {
                  name: item.name,
                  description: typeof item.description === "string" ? item.description : "",
                  argumentHint:
                    typeof asRecord(item.input).hint === "string"
                      ? String(asRecord(item.input).hint)
                      : undefined,
                },
              ]
            : [],
        );
    }
    if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
      this.configOptions = update.configOptions.map(asRecord);
    }
    if (!this.turn?.prompting || this.turn.controller.signal.aborted) return;
    const content = asRecord(update.content);
    if (content.type === "text" && typeof content.text === "string") {
      if (update.sessionUpdate === "agent_message_chunk")
        this.emit({ kind: "text_delta", content: content.text });
      if (update.sessionUpdate === "agent_thought_chunk")
        this.emit({ kind: "thinking_delta", content: content.text });
    }
    if (
      update.sessionUpdate === "usage_update" &&
      typeof update.used === "number" &&
      typeof update.size === "number"
    ) {
      this.context = { tokens: update.used, window: update.size };
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
      this.tool(this.turn, update);
  }

  private tool(turn: RunningTurn, update: Record<string, unknown>): void {
    const toolUseId = update.toolCallId;
    if (typeof toolUseId !== "string" || !toolUseId) return;
    const previous = turn.handle.tool(toolUseId);
    if (previous && !isToolActive(previous)) return;
    const title = typeof update.title === "string" ? update.title : undefined;
    const name = typeof update.name === "string" ? update.name : undefined;
    const rawInput = update.rawInput ?? undefined;
    const status = update.status;
    const finished = status === "completed" || status === "failed" || status === "cancelled";
    if (finished) turn.permissions?.finish(toolUseId);
    else turn.permissions?.update(toolUseId, { sourceName: name, title, rawInput });
    const starting = !previous && update.sessionUpdate === "tool_call";
    if (!previous && !starting && !finished) return;
    const rawOutput = update.rawOutput ?? undefined;
    let startedAt = previous?.startedAt;
    if (starting) {
      startedAt = Date.now();
      const toolName = title ?? name ?? "Tool";
      this.emit({
        kind: "tool_use",
        toolUseId,
        toolName,
        sourceName: name,
        content: toolName,
        rawInput,
        status: status === "in_progress" ? "in_progress" : "pending",
        startedAt,
      });
    }
    const content = Array.isArray(update.content)
      ? update.content
          .map((value) => asRecord(asRecord(value).content).text)
          .filter((value): value is string => typeof value === "string")
          .join("\n")
      : undefined;
    if (!finished) {
      if (previous || content !== undefined || rawOutput !== undefined) {
        this.emit({
          kind: "tool_progress",
          toolUseId,
          toolName: title,
          sourceName: name,
          content: content ?? title,
          rawInput,
          rawOutput,
          status: status === "in_progress" || status === "pending" ? status : undefined,
        });
      }
      return;
    }
    const output = rawOutput ?? previous?.rawOutput;
    this.emit({
      kind: "tool_result",
      toolUseId,
      toolName: title,
      sourceName: name,
      status,
      rawInput,
      rawOutput: output,
      content: content || (typeof output === "string" ? output : ""),
      isError: status !== "completed",
      durationMs: startedAt === undefined ? undefined : Date.now() - startedAt,
    });
  }

  private emit(event: AvionicsEvent): void {
    this.turn?.handle.emit(event);
    for (const listener of this.events) listener(event);
  }

  steer(): Promise<boolean> {
    return Promise.resolve(false);
  }

  interrupt(): Promise<boolean> {
    const turn = this.turn;
    if (!turn || turn.interrupted) return Promise.resolve(false);
    turn.interrupted = true;
    turn.permissions?.close();
    if (turn.prompting && this.sessionId) {
      this.rpc?.cancel(this.sessionId);
      turn.timer = setTimeout(() => {
        void this.abort();
      }, this.definition.interruptTimeoutMs ?? 5_000);
    } else {
      void this.abort();
    }
    return Promise.resolve(true);
  }

  async abort(): Promise<void> {
    const turn = this.turn;
    if (turn) {
      turn.interrupted = true;
      turn.permissions?.close();
      turn.controller.abort(new Error("ACP turn aborted"));
    }
    await this.disconnect();
    await this.opening?.catch(() => {});
    await turn?.handle.result;
  }

  async close(): Promise<void> {
    this.ended = true;
    await this.abort();
    this.events.clear();
  }

  configure(patch: SessionPatch): ReturnType<Session["configure"]> {
    return configureSession(this.spec, patch, (next) => {
      if (next.env !== this.spec.env || next.systemPrompt !== this.spec.systemPrompt)
        this.reconnect = true;
      this.spec = next;
    });
  }

  setMcpServers(mcpServers: Readonly<Record<string, McpServerSpec>>): Promise<void> {
    this.spec = { ...this.spec, mcpServers };
    this.reconnect = true;
    return Promise.resolve();
  }

  stopTask(): Promise<void> {
    return Promise.resolve();
  }
  cancelWake(): Promise<null> {
    return Promise.resolve(null);
  }
  commands(): readonly CommandDescriptor[] {
    return this.commandsList;
  }

  state(): SessionRuntimeState {
    return {
      runState: this.turn ? "working" : "idle",
      isRunning: !!this.turn,
      canSteer: false,
      interruptPending: this.turn?.interrupted ?? false,
      effectiveEffort: this.spec.effort ?? null,
      context: this.context ?? null,
      usage: this.usage,
      backgroundTasks: [],
      pendingApprovals: this.turn?.permissions?.requests ?? [],
      wake: null,
      driverVersion: this.version,
    };
  }

  snapshot(): SessionSnapshot {
    const spec = snapshotSpec(this.spec);
    return {
      driver: this.driver,
      sessionId: this.sessionId,
      spec,
      usage: this.usage,
      opaque: this.opaque,
    };
  }

  on(listener: (event: AvionicsEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
}

export function createAcpDriver(definition: AcpDriverSpec): Driver {
  const { id } = definition;
  const capabilities = { ...definition.capabilities, approval: "prompt" as const };
  const open = (
    spec: SessionSpec,
    launch: DriverLaunchOptions = {},
    snapshot?: SessionSnapshot,
  ) => {
    if (spec.driver !== id || (snapshot && snapshot.driver !== id))
      throw new Error("ACP driver mismatch");
    return new AcpSession({ ...definition, capabilities }, spec, launch, snapshot);
  };
  return {
    id,
    capabilities,
    async probe() {
      let transport: Transport | undefined;
      let rpc: AcpConnection | undefined;
      try {
        const args = definition.args ?? [];
        const options = {
          command: definition.command,
          args,
          cwd: process.cwd(),
          env: proxyEnv(definition.proxy, { ...process.env, ...definition.env }),
        };
        transport =
          definition.connect?.(options) ??
          spawnJsonRpc(definition.command, args, { ...options, versioned: true });
        rpc = new AcpConnection(transport);
        const init = await rpc.handshake(undefined, {
          timeoutMs: definition.startupTimeoutMs ?? STARTUP_TIMEOUT,
        });
        if (init?.protocolVersion !== ACP_PROTOCOL_VERSION)
          throw new Error("Unsupported ACP protocol version");
        return { id, capabilities, available: true, version: init.agentInfo?.version };
      } catch (error) {
        return {
          id,
          capabilities,
          available: false,
          code: "probe_failed",
          reason: errorMessage(error),
        };
      } finally {
        rpc?.close();
        await transport?.exited;
      }
    },
    models: () => Promise.resolve(definition.models ?? []),
    quota: () => Promise.resolve([]),
    async commands(cwd) {
      const session = open({ driver: id, cwd });
      try {
        await session.ready();
        return session.commands();
      } finally {
        await session.close();
      }
    },
    open,
    resume: (snapshot, launch) => open(snapshot.spec, launch, snapshot),
  };
}
