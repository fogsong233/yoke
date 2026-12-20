import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { bridgeMcpServers, type McpBridge } from "./mcp";
import { unsupportedPolicy } from "./policy";
import { proxyEnv } from "./proxy";
import { asRecord, errorMessage, JsonRpcClient, spawnJsonRpc, type Transport } from "./rpc";
import { BaseTurnHandle, type Driver, type DriverLaunchOptions, type Session } from "./session";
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
  YokeEvent,
} from "./types";

const PROTOCOL_VERSION = 1;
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

interface InitializeResult {
  protocolVersion?: number;
  agentInfo?: { version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    mcpCapabilities?: { http?: boolean };
    sessionCapabilities?: { resume?: object };
    promptCapabilities?: { image?: boolean };
  };
}

export class AcpConnection extends JsonRpcClient {
  handshake(name: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}) {
    return this.request<InitializeResult>(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name, version: name === "agent-team" ? "0" : "1" },
      },
      options,
    );
  }

  cancel(sessionId: string | null): void {
    this.notify("session/cancel", { sessionId });
  }
}

export interface AcpDriverSpec {
  readonly id: DriverId;
  readonly command: string;
  readonly args?: readonly string[];
  readonly capabilities: DriverCapabilities;
  readonly env?: Readonly<Record<string, string>>;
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
  controller: AbortController;
  timer?: NodeJS.Timeout;
}

class AcpSession implements Session {
  private readonly localId = randomUUID();
  private readonly events = new Set<(event: YokeEvent) => void>();
  private readonly tools = new Map<string, number>();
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
    const policyError = unsupportedPolicy(spec.policy);
    if (policyError) throw policyError;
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
      args,
      cwd: spec.cwd,
      env: proxyEnv(this.launch.proxy, { ...process.env, ...env, ...spec.env }),
    };
    return (
      connect?.(options) ?? spawnJsonRpc(options.command, args, { ...options, versioned: true })
    );
  }

  private async connect(signal: AbortSignal, spec: SessionSpec): Promise<void> {
    signal.throwIfAborted();
    this.startupCommands = undefined;
    const transport = this.start(spec);
    const rpc = new AcpConnection(transport, {
      notification: (method, params) => {
        if (this.rpc === rpc && method === "session/update") this.update(params);
      },
      request: (method) => {
        if (method === "session/request_permission") {
          return Promise.resolve({ outcome: { outcome: "cancelled" } });
        }
        return Promise.reject(new Error(`Unsupported ACP client method ${method}`));
      },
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
    const init = await rpc.handshake("yoke", request);
    if (init?.protocolVersion !== PROTOCOL_VERSION)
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
    this.tools.clear();
    let event: YokeEvent;
    try {
      await this.ready();
      const signal = turn.controller.signal;
      signal.throwIfAborted();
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
      event = turn.interrupted
        ? { kind: "result", content: "", interrupted: true }
        : { kind: "error", content: errorMessage(error) };
    }
    clearTimeout(turn.timer);
    for (const [toolUseId, startedAt] of this.tools) {
      this.emit({
        kind: "tool_result",
        toolUseId,
        content: turn.interrupted ? "Interrupted" : "Tool did not finish",
        isError: true,
        durationMs: Date.now() - startedAt,
      });
    }
    this.tools.clear();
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
      this.tool(update);
  }

  private tool(update: Record<string, unknown>): void {
    const toolUseId = update.toolCallId;
    if (typeof toolUseId !== "string") return;
    if (update.sessionUpdate === "tool_call" && !this.tools.has(toolUseId)) {
      const title = typeof update.title === "string" ? update.title : "Tool";
      const startedAt = Date.now();
      this.tools.set(toolUseId, startedAt);
      this.emit({ kind: "tool_use", toolUseId, toolName: title, content: title, startedAt });
    }
    const startedAt = this.tools.get(toolUseId);
    if (startedAt === undefined || (update.status !== "completed" && update.status !== "failed"))
      return;
    this.tools.delete(toolUseId);
    const content = (Array.isArray(update.content) ? update.content : [])
      .map((value) => asRecord(asRecord(value).content).text)
      .filter((value): value is string => typeof value === "string")
      .join("\n");
    this.emit({
      kind: "tool_result",
      toolUseId,
      content:
        content ||
        (update.rawOutput === undefined
          ? ""
          : typeof update.rawOutput === "string"
            ? update.rawOutput
            : JSON.stringify(update.rawOutput)),
      isError: update.status === "failed",
      durationMs: Date.now() - startedAt,
    });
  }

  private emit(event: YokeEvent): void {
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
    const policyError = unsupportedPolicy(patch.policy);
    if (policyError) return Promise.reject(policyError);
    const { goal, env, ...settings } = patch;
    this.spec = {
      ...this.spec,
      ...settings,
      ...(goal !== undefined && { goal: goal ?? undefined }),
      ...(env !== undefined && { env: env ?? undefined }),
    };
    if (env !== undefined || settings.systemPrompt !== undefined) this.reconnect = true;
    return Promise.resolve({ applied: "next_turn" });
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
      wake: null,
      driverVersion: this.version,
    };
  }

  snapshot(): SessionSnapshot {
    const { mcpServers: _, ...spec } = this.spec;
    return {
      driver: this.driver,
      sessionId: this.sessionId,
      spec,
      usage: this.usage,
      opaque: this.opaque,
    };
  }

  on(listener: (event: YokeEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }
}

export function createAcpDriver(definition: AcpDriverSpec): Driver {
  const { id, capabilities } = definition;
  const open = (
    spec: SessionSpec,
    launch: DriverLaunchOptions = {},
    snapshot?: SessionSnapshot,
  ) => {
    if (spec.driver !== id || (snapshot && snapshot.driver !== id))
      throw new Error("ACP driver mismatch");
    return new AcpSession(
      definition,
      { ...spec, mcpServers: launch.mcpServers ?? spec.mcpServers },
      launch,
      snapshot,
    );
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
          env: { ...process.env, ...definition.env },
        };
        transport =
          definition.connect?.(options) ??
          spawnJsonRpc(definition.command, args, { ...options, versioned: true });
        rpc = new AcpConnection(transport);
        const init = await rpc.handshake("yoke", {
          timeoutMs: definition.startupTimeoutMs ?? STARTUP_TIMEOUT,
        });
        if (init?.protocolVersion !== PROTOCOL_VERSION)
          throw new Error("Unsupported ACP protocol version");
        return { id, capabilities, available: true, version: init.agentInfo?.version };
      } catch (error) {
        return { id, capabilities, available: false, reason: errorMessage(error) };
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
