import {
  addTokens,
  count,
  label,
  reportedTokens,
  turnTelemetry,
  uncachedInput,
  usageFor,
  type Tokens,
} from "../../telemetry";
import { hasInlineThinkMarkup, inspectRoute } from "../../fingerprint/route";
import type {
  RateLimitSnapshot,
  RateLimitWindow,
  ContextUsage,
  RunState,
  StreamEvent,
  ToolInput,
  UsageStats,
  SessionConfig,
  SessionState,
} from "../shared/session-state";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import { emitTool, type ToolDetails } from "../shared/tool-event";
import { IdleReaper } from "../shared/idle-reaper";
import * as os from "os";
import { z } from "zod";
import { NativeMcpSocket } from "../../mcp/native-tools";
import { proxyEnv } from "../../proxy";
import { asRecord } from "../../transport/json-rpc";
import type { NativeLaunch } from "../shared/launch";
import { loginTask, taskLogin, taskProcess } from "./task";
import { fenced, formatToolUse } from "../shared/events";
import {
  AppServerClient,
  RpcRequestError,
  spawnAppServer,
  type CodexThread,
  type CodexTurn,
  type DynamicToolCallParams,
  type DynamicToolCallResponse,
  type ThreadItem,
  type ThreadTokenUsage,
  type Transport,
  type TurnError,
} from "./app-server";
import { definitionKey, toolDefinitions, type NativeToolset } from "../shared/tools";
import {
  codexContextWindow,
  codexFastTier,
  codexModelId,
  defaultEffortForModel,
  type ModelOption,
} from "../../models";

// Codex keeps these dynamic tools across resumes (codex/resume), but does
// not give them to subagents (codex/tools). MCP calls need a thread check.
const PANEL_NAMESPACE = "panel";

// "Selected model is at capacity" fails the turn at once, often after work
// was done, and passes in minutes. The prompt is in the thread by then (its
// rollout records it before the model is asked), so a retry asks to carry on
// rather than sending it again.
const CAPACITY_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000];
const CAPACITY_CONTINUE = [
  "Continue from where you left off.",
  "The previous turn was interrupted because the selected model was at capacity.",
  "Inspect the current conversation and workspace state, preserve completed work, and do not repeat commands or edits that already succeeded.",
].join(" ");

// A Codex session is one long-lived `codex app-server` (JSON-RPC over stdio,
// see codex-rpc.ts) holding one thread, started on the first message and
// resumed by thread id after a restart. A turn runs from turn/start to
// turn/completed; a message sent meanwhile is steered into it (turn/steer),
// and Stop is turn/interrupt, which leaves the process up. Frame facts are
// in the stream-debug skill; every case below has a recording in
// tests/snap/codex.
export class CodexSession extends EventEmitter {
  protected formatToolUse = formatToolUse;
  sessionId: string | null = null;
  config: SessionConfig;
  usage: UsageStats = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    turns: 0,
    duration_ms: 0,
  };

  // Replaced by the tests: the connection a session opens (a recording
  // played back, an in-memory server) instead of a real app-server.
  static hooks: {
    transport?: (session: CodexSession) => Transport;
    loginTransport?: () => Transport;
    capacityRetryDelaysMs?: number[];
  } | null = null;

  get usesInjectedRuntime(): boolean {
    return Boolean((this.constructor as typeof CodexSession).hooks?.transport);
  }

  private client: AppServerClient | null = null;
  private connecting: Promise<AppServerClient> | null = null;
  // What the running process was started with; a change takes effect by
  // restarting it (the thread resumes) before the next turn.
  private launched: string | null = null;
  private panelTools: NativeToolset | null = null;
  private initialInstructions?: string;
  private dynamicReporting = false;
  // A successful thread/start is our only evidence of installed declarations.
  // A restored session from disk has no such evidence and gets the full bridge.
  private installed?: { threadId: string; definitions: ReadonlySet<string> };
  private bridge: { name: string; socket: NativeMcpSocket; revoked: boolean } | null = null;

  private busy = false;
  // Every turn and every abort: what an older one's requests answer later
  // is no business of the current one.
  private generation = 0;
  private turnId: string | null = null;
  // Codex announced the turn (turn/started): it can be interrupted.
  private turnStarted = false;
  private measuredTokens?: Tokens;
  private usageWatermark: number | null = null;
  private measuredModel?: string;
  private observedModel?: string;
  private observedProvider?: string;
  private reasoningObserved = false;
  private replySample = "";
  private inlineThinkMarkup = false;
  private turnStartedAt = 0;
  private interruptRequested = false;
  private interruptSent = false;
  // Steers waiting for the turn's id (turn/start not answered yet).
  private turnWaiters: Array<() => void> = [];
  // The turn's error (an `error` notification); turn/completed follows.
  private turnError: TurnError | null = null;
  // The panel's turn runs on in a new one of codex's once this fires.
  private capacityRetry: NodeJS.Timeout | null = null;
  private capacityRetries = 0;
  private compacting = false;
  // The turn was started with a prompt: its first userMessage item is that
  // prompt, any later one a message steered in.
  private awaitingPrompt = false;
  private steers: string[] = [];
  private textEmitted = false;
  private itemText = new Map<string, number>();
  private itemStartedAt = new Map<string, number>();
  private openTools = new Set<string>();
  private context: ContextUsage | undefined;
  private rateLimits: RateLimitSnapshot | null = null;
  // Codex repeats a warning on every turn (a model without metadata): each
  // is shown once.
  private warned = new Set<string>();
  // Subagent threads by id, as cards of the turn that spawned them.
  private subagents = new Map<
    string,
    { description: string; startedAt: number; lastText: string; done: boolean }
  >();

  private readonly models?: () => readonly ModelOption[];
  private launch?: NativeLaunch;
  private exit?: Promise<void>;
  private starts = 0;
  private idleResume = false;
  private goalMayRun?: boolean;
  private readonly runningCommands = new Set<string>();
  private readonly runningAgents = new Set<string>();
  private readonly childUsage = new Map<
    string,
    {
      watermark: number | null;
      turns: Map<string, Tokens>;
    }
  >();
  private readonly reaper = new IdleReaper(
    () =>
      !!this.client &&
      !this.client.closed &&
      !!this.sessionId &&
      this.usage.turns > 0 &&
      !this.hasPendingWork,
    () => {
      this.idleResume = true;
      this.closeProcess(true);
      return this.exit;
    },
  );

  // A foreground turn can finish while its children, commands or goal are still live.
  // Both idle reaping and managed updates must leave that app-server in place.
  get hasPendingWork(): boolean {
    if (this.busy || this.connecting) return true;
    if (!this.client || this.client.closed) return false;
    return (
      !!(this.goalMayRun ?? this.config.goal) ||
      this.client.hasPendingWork ||
      !!this.bridge?.socket.hasPendingWork ||
      this.openTools.size > 0 ||
      this.runningCommands.size > 0 ||
      this.runningAgents.size > 0
    );
  }

  setIdleReapMs(ms: number): void {
    this.reaper.configure(ms);
  }

  get startupEpoch() {
    return this.starts;
  }

  setLaunch(launch: NativeLaunch): void {
    this.launch = launch;
    if (!this.busy) this.closeProcess();
  }

  ready(): Promise<unknown> {
    return this.connect();
  }

  stopped(): Promise<void> | undefined {
    return this.exit;
  }

  constructor(config: SessionConfig, models?: () => readonly ModelOption[]) {
    super();
    this.config = config;
    this.models = models;
    this.on("runState", this.reaper.refresh);
  }

  get isRunning(): boolean {
    return this.busy;
  }

  get canReleaseHistory(): boolean {
    return !this.client && !this.connecting;
  }

  get runState(): RunState {
    return this.busy ? "working" : "idle";
  }

  get effectiveEffort(): string | null {
    return (
      this.config.effort ??
      (this.config.model ? defaultEffortForModel(this.config.model, this.models?.()) : null)
    );
  }

  get canSteer(): boolean {
    return !this.capacityRetry;
  }

  get interruptPending(): boolean {
    return this.interruptRequested;
  }

  // Effort, model and Fast are turn/start parameters: they apply from the
  // next turn without touching the process.
  setEffort(level: string): void {
    this.config.effort = level;
  }

  setFastMode(on: boolean): void {
    this.config.fast = on || undefined;
  }

  setModel(model: string, effort: string | undefined, fast: boolean): void {
    this.config.model = model;
    this.config.effort = effort;
    this.config.fast = fast || undefined;
    this.observedModel = undefined;
  }

  setGoal(goal: string | null): void {
    if (goal) this.goalMayRun = true;
    this.config.goal = goal ?? undefined;
  }

  setProviderEnv(env: Record<string, string> | undefined): void {
    this.config.providerEnv = env;
  }

  // Revocation applies even to calls from a turn already in progress.
  setPanelTools(tools: NativeToolset | null): void {
    const grant = tools?.tools.find((t) => t.transient)?.grantId;
    const previous = this.panelTools?.tools.find((t) => t.transient)?.grantId;
    const sameGrant =
      !!grant && grant === previous && this.panelTools?.workerReporting === tools?.workerReporting;
    this.panelTools = tools;
    if (
      this.bridge &&
      !sameGrant &&
      (this.config.task || !tools?.workerReporting || grant !== previous)
    )
      this.bridge.revoked = true;
  }

  // What of the provider env is codex's: the server's carries other
  // backends' credentials too (a Claude login token), which neither belong
  // in codex's commands nor restart it when they change.
  private codexEnv(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.config.providerEnv ?? {}).filter(([k]) => /^(OPENAI|CODEX)_/.test(k)),
    );
  }

  // The process's environment and the thread's resume parameters that only
  // a restart changes.
  private launchKey(): string {
    return JSON.stringify([
      this.codexEnv(),
      this.config.model ? codexContextWindow(this.config.model) : null,
      this.launch?.executable,
      this.launch?.args,
      this.launch?.runtimeEnv,
      this.launch?.proxy,
    ]);
  }

  private env(): NodeJS.ProcessEnv {
    const env = proxyEnv(this.launch?.proxy, {
      ...process.env,
      ...this.launch?.runtimeEnv,
      ...this.codexEnv(),
    });
    // codex reads an API key login from CODEX_API_KEY.
    if (env.OPENAI_API_KEY && !env.CODEX_API_KEY) env.CODEX_API_KEY = env.OPENAI_API_KEY;
    return env;
  }

  private connect(): Promise<AppServerClient> {
    if (this.client && !this.client.closed && !this.connecting) {
      return Promise.resolve(this.client);
    }
    if (!this.connecting) {
      const opening: Promise<AppServerClient> = this.reaper.start(
        () => this.open(),
        () => this.connecting === opening,
      );
      this.connecting = opening;
      void opening
        .finally(() => {
          if (this.connecting === opening) this.connecting = null;
          this.reaper.refresh();
        })
        .catch(() => {});
    }
    return this.connecting;
  }

  private async open(): Promise<AppServerClient> {
    const key = this.launchKey();
    const env = this.env();
    const transport =
      (this.constructor as typeof CodexSession).hooks?.transport?.(this) ??
      spawnAppServer({
        ...(this.config.task ? taskProcess(this.config.cwd, env) : { cwd: this.config.cwd, env }),
        executable: this.launch?.executable,
        args: this.launch?.args && [...this.launch.args],
      });
    const client: AppServerClient = new AppServerClient(transport, {
      notification: (method, params) => {
        if (client === this.client) this.onNotification(method, params);
      },
      // A process being shut down calls no panel tool any more.
      request: (method, params) =>
        client === this.client
          ? this.onRequest(method, params)
          : Promise.reject(new Error("This session's app-server is shutting down.")),
      close: (reason) => this.onClose(client, reason),
      activity: this.reaper.refresh,
    });
    this.client = client;
    this.usageWatermark = null;
    try {
      await client.initialize({ timeoutMs: this.launch?.startupTimeoutMs });
      if (this.config.task) {
        await loginTask(client, this.config.cwd, () =>
          taskLogin(
            env,
            false,
            (this.constructor as typeof CodexSession).hooks?.loginTransport?.(),
          ),
        );
      }
      if (client !== this.client) throw new Error("The app-server was replaced while starting.");
      const threadId = await this.openThread(client);
      if (client !== this.client) throw new Error("The app-server was replaced while starting.");
      this.sessionId = threadId;
      this.idleResume = false;
    } catch (e) {
      if (this.client === client) this.detach();
      client.close();
      throw e;
    }
    this.launched = key;
    this.starts++;
    return client;
  }

  private threadParams(extra: Record<string, unknown> = {}): Record<string, unknown> {
    const model = this.config.model;
    const window = model ? codexContextWindow(model, this.models?.()) : null;
    const additionalMcp = this.config.probeMode
      ? []
      : Object.entries(this.launch?.mcpServers ?? {}).map(([name, server]) => {
          if (server.transport !== "stdio")
            throw new Error("Expected a stdio MCP bridge for Codex");
          return [
            name,
            { command: server.command, args: server.args, env: server.env, required: true },
          ];
        });
    if (additionalMcp.length)
      extra = {
        ...extra,
        mcp_servers: { ...Object.fromEntries(additionalMcp), ...asRecord(extra.mcp_servers) },
      };
    return {
      cwd: this.config.cwd,
      ...(model && { model: codexModelId(model) }),
      sandbox: this.config.probeMode ? "read-only" : "danger-full-access",
      approvalPolicy: "never",
      serviceTier: this.serviceTier(),
      ...((window || Object.keys(extra).length) && {
        config: { ...(window && { model_context_window: window }), ...extra },
      }),
    };
  }

  private async openThread(client: AppServerClient): Promise<string> {
    this.initialInstructions = undefined;
    this.dynamicReporting = false;
    if (this.sessionId) {
      const installed =
        this.installed?.threadId === this.sessionId ? this.installed.definitions : undefined;
      if (installed && this.panelTools?.workerReporting) {
        this.dynamicReporting = !toolDefinitions(
          this.panelTools.tools.filter((t) => !t.transient),
          installed,
        ).length;
      }
      const extra = this.needsBridge()
        ? await this.workerBridge(client, this.sessionId, installed)
        : {};
      try {
        const res = await this.resume(client, {
          threadId: this.sessionId,
          ...this.threadParams(extra),
          excludeTurns: true,
        });
        if (res.thread.id !== this.sessionId) throw new Error("Codex resumed a different thread.");
        this.noteThreadMetadata(res);
        return this.sessionId;
      } catch (e) {
        // MCP startup errors can also contain "thread not found". Only
        // Codex's own missing rollout response warrants a new thread.
        if (
          client !== this.client ||
          !(e instanceof RpcRequestError) ||
          e.error.code !== -32600 ||
          e.message !== `no rollout found for thread id ${this.sessionId}`
        )
          throw e;
        if (this.idleResume) {
          // Fail this turn rather than silently drop the context the idle reaper put at risk.
          // The next turn starts a fresh thread instead of failing on the same lookup forever.
          this.idleResume = false;
          throw new Error(
            `The Codex thread was lost after its idle app-server stopped (${e.message}). The next message starts a fresh thread without the earlier conversation.`,
          );
        }
        this.closeBridge();
        this.emit("event", {
          kind: "notice",
          level: "warning",
          content: `The Codex thread could not be resumed (${e.message}); this is a fresh thread without the earlier conversation.`,
        });
      }
    }
    this.context = undefined;
    // Keep per-turn grants out of the immutable tool set persisted on the thread.
    const stable = this.panelTools?.tools.filter((t) => !t.transient);
    const dynamic =
      this.config.probeMode || this.config.task || !stable?.length || !this.panelTools
        ? null
        : { ...this.panelTools, tools: stable };
    this.initialInstructions = dynamic?.instructions;
    this.dynamicReporting = !!dynamic?.workerReporting;
    const config =
      !this.config.probeMode && this.needsBridge() ? await this.workerBridge(client, null) : {};
    const definitions = toolDefinitions(dynamic?.tools ?? []);
    const res = await client.request<{
      thread: CodexThread;
      model?: string;
      modelProvider?: string;
    }>("thread/start", {
      ...this.threadParams(config),
      ...(dynamic && {
        developerInstructions: dynamic.instructions,
        dynamicTools: [this.panelNamespace(definitions)],
      }),
      ...(!dynamic &&
        !this.config.task &&
        this.config.systemPrompt && {
          developerInstructions: this.config.systemPrompt,
        }),
    });
    this.noteThreadMetadata(res);
    if (this.client === client) {
      this.installed = {
        threadId: res.thread.id,
        definitions: new Set(definitions.map(definitionKey)),
      };
    }
    return res.thread.id;
  }

  private async resume(client: AppServerClient, params: Record<string, unknown>) {
    // A retiring app-server can still hold the rollout lock when task permissions change.
    const backoff = [50, 150, 300, 500, 1000];
    for (;;) {
      try {
        return await client.request<{
          thread: CodexThread;
          model?: string;
          modelProvider?: string;
        }>("thread/resume", params);
      } catch (e) {
        const wait = backoff.shift();
        if (
          !this.config.task ||
          !wait ||
          !(e instanceof RpcRequestError) ||
          e.error.code !== -32600 ||
          e.message !== `thread ${this.sessionId} already has an active writer`
        )
          throw e;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (client !== this.client) throw e;
      }
    }
  }

  private needsBridge() {
    if (this.config.probeMode) return false;
    return this.config.task
      ? !!this.panelTools
      : (!!this.panelTools?.workerReporting && !this.dynamicReporting) ||
          !!this.panelTools?.tools.some((t) => t.transient);
  }

  // 0.177.3 restores the original dynamic tools and cannot replace them.
  // A resumed worker may have started read-only. The MCP namespace is
  // stable across resumes so the application context stays unchanged.
  private async workerBridge(
    client: AppServerClient,
    threadId: string | null,
    installed?: ReadonlySet<string>,
  ) {
    const name = this.config.task
      ? "panel"
      : "agent_team_" +
        createHash("sha256")
          .update(threadId ?? "")
          .digest("hex")
          .slice(0, 16);
    const socket = NativeMcpSocket.forCodex(
      threadId ?? (() => this.sessionId),
      () =>
        client === this.client &&
        (!threadId || threadId === this.sessionId) &&
        this.bridge &&
        !this.bridge.revoked &&
        (this.config.task ||
          this.panelTools?.workerReporting ||
          this.panelTools?.tools.some((t) => t.transient))
          ? this.config.task || (this.panelTools?.workerReporting && !this.dynamicReporting)
            ? this.panelTools
            : this.panelTools && {
                ...this.panelTools,
                tools: this.panelTools.tools.filter((t) => t.transient),
              }
          : null,
      installed,
    );
    this.bridge = { name, socket, revoked: false };
    socket.onSettled = this.reaper.refresh;
    await socket.listen();
    const { command, args } = socket.command(name);
    return {
      mcp_servers: {
        [name]: { command, args, required: true, default_tools_approval_mode: "approve" },
      },
    };
  }

  private panelNamespace(definitions: ReturnType<typeof toolDefinitions>): Record<string, unknown> {
    return {
      type: "namespace",
      name: PANEL_NAMESPACE,
      description: "The Yoke panel: its projects, sessions and board.",
      tools: definitions.map((definition) => ({ type: "function", ...definition })),
    };
  }

  private serviceTier(): string {
    const tier =
      this.config.fast && this.config.model
        ? codexFastTier(this.config.model, this.models?.())
        : null;
    // Explicit either way: the user's config.toml may name a tier of its own.
    return tier ?? "default";
  }

  private turnParams(): Record<string, unknown> {
    const model = this.config.model;
    return {
      ...(model && { model: codexModelId(model) }),
      ...(this.config.effort && { effort: this.config.effort }),
      serviceTier: this.serviceTier(),
      // gpt-6 models default to no reasoning summary at all.
      summary: "detailed",
    };
  }

  async send(message: string): Promise<void> {
    if (this.busy) throw new Error("Session is busy");
    const compact = message.trim() === "/compact";
    this.beginTurn(!compact);
    this.compacting = compact;
    return this.runTurn(message, this.generation);
  }

  private async runTurn(message: string, generation: number) {
    // A turn stopped and replaced meanwhile: what this one's requests do
    // later is not the new turn's.
    try {
      if (this.client && this.launched !== this.launchKey()) this.closeProcess();
      let client = await this.connect();
      // Recheck after connecting: Report can change during startup. A goal
      // may also have carried on by itself during a capacity retry.
      while (generation === this.generation && this.busy && !this.turnId) {
        if (this.compacting) {
          await client.request("thread/compact/start", { threadId: this.sessionId });
          return;
        }
        const needBridge = this.needsBridge();
        if (!this.bridge?.revoked && needBridge === !!this.bridge) {
          await this.startTurn(client, message, generation);
          return;
        }
        this.closeProcess();
        client = await this.connect();
      }
    } catch (e) {
      if (generation === this.generation && this.busy) {
        this.failTurn(`[Codex error] ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  private async startTurn(client: AppServerClient, text: string, generation: number) {
    const tools = this.panelTools;
    const worker = tools?.workerReporting;
    if (tools?.instructions !== this.initialInstructions) this.initialInstructions = undefined;
    const context = this.config.task
      ? tools?.instructions || "No panel actions are authorized this turn."
      : !this.initialInstructions &&
          (worker !== undefined || tools?.tools.some((t) => t.transient)) &&
          tools
        ? [
            "These current panel instructions supersede any earlier project role and tool permissions.",
            tools.instructions,
            this.bridge
              ? `For panel tools missing from panel use mcp__${this.bridge.name}. Never repeat a report through both namespaces.`
              : "",
          ].join("\n\n")
        : undefined;
    this.measuredModel = this.config.model;
    const res = await client.request<{ turn: CodexTurn }>("turn/start", {
      threadId: this.sessionId,
      input: [{ type: "text", text, text_elements: [] }],
      ...(context && { additionalContext: { panel: { kind: "application", value: context } } }),
      ...this.turnParams(),
    });
    if (generation === this.generation && !this.turnId && res.turn.status === "inProgress") {
      this.turnId = res.turn.id;
      this.releaseTurnWaiters();
    }
  }

  private retryAfterCapacity(error: TurnError): boolean {
    const delays =
      (this.constructor as typeof CodexSession).hooks?.capacityRetryDelaysMs ??
      CAPACITY_RETRY_DELAYS_MS;
    if (this.compacting || this.interruptRequested || this.capacityRetries >= delays.length) {
      return false;
    }
    const delay = delays[this.capacityRetries++];
    this.emit("event", {
      kind: "retry",
      content: `${error.message} Retrying in ${Math.ceil(delay / 1000)}s (${this.capacityRetries}/${delays.length}).`,
    });
    this.turnId = null;
    this.turnStarted = false;
    this.interruptSent = false;
    this.turnError = null;
    // Dropped with the failed turn, like a stopped one's: the queue runs them.
    const unread = this.steers.splice(0);
    if (unread.length) this.emit("unread", unread);
    const generation = this.generation;
    this.capacityRetry = setTimeout(() => void this.carryOn(generation), delay);
    return true;
  }

  private carryOn(generation: number): Promise<void> {
    this.capacityRetry = null;
    this.awaitingPrompt = true;
    return this.runTurn(CAPACITY_CONTINUE, generation);
  }

  // A message for the running turn: false when there is none to take it
  // (it ended meanwhile, or it is one codex does not steer), and the
  // caller sends it as a turn of its own. Taken, it is the model's at its
  // next request: `steered` says when, `unread` at the turn's end that it
  // never came.
  async steer(message: string, inputId: string): Promise<boolean> {
    if (!this.busy || this.interruptRequested || message.trim() === "/compact") return false;
    // No turn to take it for minutes: it waits in the queue instead.
    if (this.capacityRetry) return false;
    const generation = this.generation;
    if (!this.turnId) await new Promise<void>((r) => this.turnWaiters.push(r));
    const client = this.client;
    const turnId = this.turnId;
    if (generation !== this.generation || !turnId || !client || this.interruptRequested) {
      return false;
    }
    // Before the request: its userMessage item can come before the answer.
    this.steers.push(inputId);
    try {
      await client.request("turn/steer", {
        threadId: this.sessionId,
        input: [{ type: "text", text: message, text_elements: [] }],
        expectedTurnId: turnId,
        clientUserMessageId: inputId,
      });
    } catch {
      const i = this.steers.indexOf(inputId);
      if (i >= 0) this.steers.splice(i, 1);
      return false;
    }
    return true;
  }

  // Stops the running turn; the process lives on. False when none runs.
  async interrupt(): Promise<boolean> {
    if (!this.busy) return false;
    if (this.capacityRetry) {
      this.endTurn(this.resultEvent(true));
      return true;
    }
    this.interruptRequested = true;
    await this.sendInterrupt();
    return true;
  }

  // Only once codex started the turn (turn/started): before, there is no
  // turn of its to stop. A failed request leaves the turn running, and a
  // second Stop tries again.
  private async sendInterrupt(): Promise<void> {
    const client = this.client;
    if (!client || !this.turnStarted || !this.turnId || this.interruptSent) return;
    this.interruptSent = true;
    const generation = this.generation;
    try {
      await client.request("turn/interrupt", { threadId: this.sessionId, turnId: this.turnId });
    } catch {
      if (generation !== this.generation) return;
      this.interruptSent = false;
      this.interruptRequested = false;
    }
  }

  private releaseTurnWaiters(): void {
    for (const release of this.turnWaiters.splice(0)) release();
  }

  // Ends the process. A turn it cuts off ends without a terminal event; the
  // workspace closes its message itself.
  abort(): void {
    this.generation++;
    this.closeProcess();
    if (this.busy) this.endTurn();
  }

  private closeProcess(graceful = false): void {
    const client = this.client;
    if (client?.exited) this.exit = client.exited;
    this.detach();
    this.connecting = null;
    this.stopSubagents();
    client?.close(graceful);
  }

  private detach(): void {
    this.client = null;
    this.observedModel = undefined;
    this.observedProvider = undefined;
    this.closeBridge();
    this.runningCommands.clear();
    this.runningAgents.clear();
    this.childUsage.clear();
    this.reaper.refresh();
  }

  private closeBridge(): void {
    this.bridge?.socket.close();
    this.bridge = null;
  }

  private onClose(client: AppServerClient, reason: string): void {
    if (client !== this.client) return;
    this.detach();
    this.stopSubagents();
    if (this.busy) this.failTurn(`[Codex error] ${reason}`);
  }

  private beginTurn(withPrompt: boolean): void {
    this.measuredTokens = undefined;
    this.measuredModel = this.config.model;
    this.reasoningObserved = false;
    this.replySample = "";
    this.inlineThinkMarkup = false;
    this.generation++;
    this.busy = true;
    this.turnId = null;
    this.turnStarted = false;
    this.turnStartedAt = Date.now();
    this.interruptRequested = false;
    this.interruptSent = false;
    this.turnError = null;
    this.capacityRetries = 0;
    this.compacting = false;
    this.awaitingPrompt = withPrompt;
    this.steers = [];
    this.textEmitted = false;
    this.itemText.clear();
    this.itemStartedAt.clear();
    this.openTools.clear();
    this.emit("runState", "working");
  }

  // busy clears before the terminal event: the workspace moves its queue
  // on that event and checks isRunning.
  private endTurn(terminal?: StreamEvent, stopReason?: CodexTurn["status"]): void {
    if (this.measuredTokens || this.turnStarted) {
      const expected = this.measuredModel ? codexModelId(this.measuredModel) : null;
      const route = inspectRoute({
        env: this.env(),
        proxy: this.launch?.proxy,
        baseUrlVars: ["OPENAI_BASE_URL", "OPENAI_API_BASE"],
        reportedProvider: this.observedProvider,
      });
      const reasoning =
        this.reasoningObserved || (this.measuredTokens?.reasoningTokens ?? 0) > 0
          ? ("reasoning-present" as const)
          : null;
      const anomalies =
        this.inlineThinkMarkup && !reasoning ? (["inline-think-markup"] as const) : undefined;
      this.emit(
        "turnTelemetry",
        turnTelemetry(
          "codex",
          "app-server",
          this.measuredModel,
          expected,
          [usageFor(this.observedModel ?? null, this.measuredTokens ?? reportedTokens())],
          this.observedModel ? [this.observedModel] : [],
          stopReason,
          reasoning,
          "turn",
          { route, ...(anomalies && { anomalies }) },
        ),
      );
    }
    this.replySample = "";
    this.inlineThinkMarkup = false;
    this.measuredTokens = undefined;
    this.turnStarted = false;
    this.busy = false;
    clearTimeout(this.capacityRetry ?? undefined);
    this.capacityRetry = null;
    this.turnId = null;
    this.interruptRequested = false;
    this.usage.turns++;
    this.usage.duration_ms += Date.now() - this.turnStartedAt;
    this.releaseTurnWaiters();
    const unread = this.steers.splice(0);
    if (unread.length) this.emit("unread", unread);
    if (terminal) this.emit("event", terminal);
    this.emit("runState", "idle");
  }

  private failTurn(content: string): void {
    this.closeTools("(stopped)");
    this.endTurn({ kind: "error", content });
  }

  // Calls the turn left without a completion: an interrupted command gets
  // no item/completed (codex/interrupt).
  private closeTools(content: string, status: ToolDetails["status"] = "incomplete"): void {
    for (const id of this.openTools) {
      emitTool(this, { kind: "tool_result", content, toolUseId: id, isError: true }, { status });
    }
    this.openTools.clear();
  }

  // The process is gone, and the subagents it ran with it.
  private stopSubagents(): void {
    for (const [taskId, card] of this.subagents) {
      if (card.done) continue;
      card.done = true;
      this.emit("event", {
        kind: "subagent_done",
        content: "",
        subagent: {
          taskId,
          description: card.description,
          status: "stopped",
          durationMs: Date.now() - card.startedAt,
        },
      });
    }
  }

  private completeTurn(turn: CodexTurn): void {
    if (!this.busy || (this.turnId && turn.id !== this.turnId)) return;
    if (turn.status === "interrupted") {
      this.closeTools("(interrupted)", "cancelled");
      this.endTurn(this.resultEvent(true), turn.status);
      return;
    }
    if (turn.status === "failed") {
      const error = turn.error ?? this.turnError;
      this.closeTools("(stopped)");
      if (error?.codexErrorInfo === "usageLimitExceeded") {
        this.endTurn(this.refused(error), turn.status);
        return;
      }
      if (error?.codexErrorInfo === "serverOverloaded" && this.retryAfterCapacity(error)) return;
      this.endTurn(
        { kind: "error", content: `[Codex error] ${errorText(error?.message)}` },
        turn.status,
      );
      return;
    }
    this.closeTools("(no result)");
    this.endTurn(this.resultEvent(false), turn.status);
  }

  private resultEvent(interrupted: boolean): StreamEvent {
    return {
      kind: "result",
      content: "",
      context: this.context,
      effort: this.effectiveEffort ?? undefined,
      ...(interrupted && { interrupted: true }),
    };
  }

  // A turn the usage limit refused (codex/usage-limit): the limit's window
  // and reset come in the account/rateLimits/updated sent just before.
  private refused(error: TurnError): StreamEvent {
    const spent = [this.rateLimits?.primary, this.rateLimits?.secondary]
      .filter((w): w is RateLimitWindow => !!w && w.usedPercent >= 100)
      .sort((a, b) => (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
    const rateLimitType = spent ? windowType(spent) : undefined;
    const resetsAt = spent?.resetsAt ?? undefined;
    this.emit("rateLimit", { rateLimitType, resetsAt });
    const label = rateLimitType ? ` (${rateLimitType.replace(/_/g, "-")})` : "";
    const reset = resetsAt ? ` Resets at ${new Date(resetsAt * 1000).toLocaleString()}.` : "";
    return {
      kind: "error",
      content: spent ? `Usage limit reached${label}.${reset}` : `[Codex error] ${error.message}`,
    };
  }

  private onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.config.task) {
      if (method === "account/chatgptAuthTokens/refresh")
        return this.refreshTaskLogin(params.previousAccountId);
      return Promise.reject(new Error("Unsupported task server request"));
    }
    if (method === "item/tool/call")
      return this.callTool(params as unknown as DynamicToolCallParams);
    return Promise.reject(new Error(`Yoke does not answer ${method}`));
  }

  private async refreshTaskLogin(previous: unknown) {
    const login = await taskLogin(
      this.env(),
      true,
      (this.constructor as typeof CodexSession).hooks?.loginTransport?.(),
    );
    if (login.type !== "chatgptAuthTokens" || (previous && previous !== login.chatgptAccountId))
      throw Error("Codex login changed. Reopen this conversation.");
    return {
      accessToken: login.accessToken,
      chatgptAccountId: login.chatgptAccountId,
      chatgptPlanType: login.chatgptPlanType,
    };
  }

  private async callTool(call: DynamicToolCallParams): Promise<DynamicToolCallResponse> {
    const reply = (text: string, success: boolean): DynamicToolCallResponse => ({
      contentItems: [{ type: "inputText", text }],
      success,
    });
    const tool =
      call.namespace === PANEL_NAMESPACE && this.sessionId && call.threadId === this.sessionId
        ? this.panelTools?.tools.find((t) => !t.transient && t.name === call.tool)
        : undefined;
    if (!tool) return reply(`${call.tool} is not available to this session.`, false);
    const args = z.object(tool.shape).safeParse(call.arguments ?? {});
    if (!args.success) return reply(z.prettifyError(args.error), false);
    try {
      return reply(await tool.handler(args.data), true);
    } catch (e) {
      return reply(e instanceof Error ? e.message : String(e), false);
    }
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    const item = params.item as ThreadItem | undefined;
    if (item?.type === "commandExecution") {
      if (
        method === "item/started" ||
        (method === "item/completed" && item.exitCode == null && item.status === "completed")
      )
        this.runningCommands.add(item.id);
      else if (method === "item/completed" && (item.exitCode != null || item.status === "declined"))
        this.runningCommands.delete(item.id);
    }
    if (item?.type === "subAgentActivity") {
      if (item.kind === "started" || item.kind === "interacted")
        this.runningAgents.add(item.agentThreadId);
      else this.runningAgents.delete(item.agentThreadId);
    }
    if (method === "item/completed" && item?.type === "collabAgentToolCall") {
      for (const id of item.receiverThreadIds ?? []) {
        if (item.tool === "closeAgent") this.runningAgents.delete(id);
        else if (!this.subagents.get(id)?.done) this.runningAgents.add(id);
      }
    }
    const threadId = params.threadId as string | undefined;
    if (threadId && threadId !== this.sessionId) {
      if (
        this.runningAgents.has(threadId) ||
        this.subagents.has(threadId) ||
        this.childUsage.has(threadId)
      ) {
        this.noteChildUsage(threadId, method, params);
      }
      this.onSubagentNotification(threadId, method, params);
      return;
    }
    switch (method) {
      case "thread/started":
        this.noteThreadMetadata(params);
        break;
      case "thread/settings/updated": {
        const settings = asRecord(params.threadSettings);
        const model = label(settings.model);
        const provider = label(settings.modelProvider);
        if (model) this.observedModel = model;
        if (provider) this.observedProvider = provider;
        break;
      }
      case "thread/goal/updated": {
        const status = asRecord(params.goal).status;
        this.goalMayRun = status !== "complete" && status !== "completed";
        break;
      }
      case "thread/goal/cleared":
        this.goalMayRun = false;
        break;
      case "turn/started": {
        const turn = params.turn as CodexTurn;
        if (!this.busy) {
          // A turn codex started itself (a goal carrying on).
          this.beginTurn(false);
          this.emit("event", { kind: "notice", level: "wakeup", content: "Codex carried on" });
        }
        clearTimeout(this.capacityRetry ?? undefined);
        this.capacityRetry = null;
        this.turnId = turn.id;
        this.turnStarted = true;
        this.releaseTurnWaiters();
        if (this.interruptRequested) void this.sendInterrupt();
        break;
      }
      case "turn/completed":
        this.completeTurn(params.turn as CodexTurn);
        break;
      case "item/started":
        if (item?.type === "reasoning") this.reasoningObserved = true;
        this.itemStarted(params.item as ThreadItem);
        break;
      case "item/completed":
        this.itemCompleted(params.item as ThreadItem);
        break;
      case "item/agentMessage/delta":
        this.text(params.itemId as string, params.delta as string);
        break;
      case "item/reasoning/summaryTextDelta":
        this.emit("event", { kind: "thinking_delta", content: params.delta as string });
        break;
      case "thread/tokenUsage/updated":
        if (this.busy && (!this.turnId || params.turnId === this.turnId))
          this.noteTokens(params.tokenUsage as ThreadTokenUsage);
        break;
      case "account/rateLimits/updated":
        this.noteRateLimits(params.rateLimits as RateLimitSnapshot);
        break;
      case "error": {
        const error = params.error as TurnError;
        if (params.willRetry) this.emit("event", { kind: "retry", content: error.message });
        else this.turnError = error;
        break;
      }
      case "turn/plan/updated": {
        const plan = (params.plan as Array<{ step: string; status: string }>) ?? [];
        const lines = plan.map((p) => `- [${p.status === "completed" ? "x" : " "}] ${p.step}`);
        if (lines.length) {
          this.emit("event", {
            kind: "notice",
            level: "info",
            content: `**Plan**\n${lines.join("\n")}`,
          });
        }
        break;
      }
      case "warning":
        if (threadId && !this.warned.has(params.message as string)) {
          this.warned.add(params.message as string);
          this.emit("event", {
            kind: "notice",
            level: "warning",
            content: `Codex: ${params.message as string}`,
          });
        }
        break;
    }
  }

  private noteThreadMetadata(source: {
    model?: unknown;
    modelProvider?: unknown;
    thread?: unknown;
  }): void {
    const thread = asRecord(source.thread);
    const model = label(source.model) ?? label(thread.model);
    const provider = label(source.modelProvider) ?? label(thread.modelProvider);
    if (model) this.observedModel = model;
    if (provider) this.observedProvider = provider;
  }

  // Several agent messages in a turn are paragraphs of one reply.
  private text(itemId: string, delta: string): void {
    if (!delta) return;
    if (!this.inlineThinkMarkup && this.replySample.length < 4096) {
      this.replySample += delta.slice(0, 4096 - this.replySample.length);
      if (hasInlineThinkMarkup(this.replySample)) this.inlineThinkMarkup = true;
    }
    const sent = this.itemText.get(itemId);
    const lead = sent === undefined && this.textEmitted ? "\n\n" : "";
    this.itemText.set(itemId, (sent ?? 0) + delta.length);
    this.textEmitted = true;
    this.emit("event", { kind: "text_delta", content: lead + delta });
  }

  private toolUse(
    item: ThreadItem,
    toolName: string,
    content: string,
    toolInput?: ToolInput,
  ): void {
    this.openTools.add(item.id);
    const startedAt = Date.now();
    this.itemStartedAt.set(item.id, startedAt);
    emitTool(
      this,
      {
        kind: "tool_use",
        toolName,
        content,
        ...(toolInput && { toolInput }),
        toolUseId: item.id,
        startedAt,
      },
      {
        sourceName: "tool" in item ? item.tool : item.type,
        rawInput: "arguments" in item ? item.arguments : toolInput,
      },
    );
  }

  private toolResult(
    item: ThreadItem,
    content: string,
    isError = false,
    durationMs?: number | null,
    details: ToolDetails = {},
  ): void {
    if (!this.openTools.delete(item.id)) return;
    const started = this.itemStartedAt.get(item.id);
    emitTool(
      this,
      {
        kind: "tool_result",
        content,
        toolUseId: item.id,
        ...(isError && { isError: true }),
        durationMs: durationMs ?? (started !== undefined ? Date.now() - started : undefined),
      },
      details,
    );
  }

  private itemStarted(item: ThreadItem): void {
    switch (item.type) {
      case "userMessage": {
        if (this.awaitingPrompt) {
          this.awaitingPrompt = false;
          break;
        }
        // Tagged with the panel's id, or untagged and taken in order sent.
        const i = item.clientId ? this.steers.indexOf(item.clientId) : 0;
        const [inputId] = i >= 0 ? this.steers.splice(i, 1) : [];
        if (!inputId) break;
        // What follows answers the steered message: a reply of its own.
        this.textEmitted = false;
        this.emit("steered", inputId);
        break;
      }
      case "reasoning":
        this.itemStartedAt.set(item.id, Date.now());
        break;
      case "commandExecution": {
        const command = commandText(item);
        this.toolUse(item, "Bash", `**Bash**\n${fenced(command, "bash")}`, commandInput(command));
        break;
      }
      case "fileChange": {
        const paths = item.changes.map((c) => c.path.trim()).filter(Boolean);
        this.toolUse(
          item,
          "Edit",
          `**Edit**\n${fenced(changeList(item.changes))}`,
          paths.length > 0
            ? {
                tool: "Edit",
                file_path: paths[0],
                ...(paths.length > 1 && { file_paths: paths }),
              }
            : undefined,
        );
        break;
      }
      case "mcpToolCall":
      case "dynamicToolCall": {
        if (item.type === "mcpToolCall" && item.server !== this.bridge?.name) {
          this.toolUse(item, "MCP", `**MCP** \`${item.server}.${item.tool}\``);
          break;
        }
        const name =
          item.type === "mcpToolCall" || item.namespace === PANEL_NAMESPACE
            ? `mcp__panel__${item.tool}`
            : item.tool;
        const input = (item.arguments ?? {}) as Record<string, unknown>;
        this.toolUse(item, name, this.formatToolUse({ name, input }));
        break;
      }
      case "webSearch":
        this.toolUse(item, "WebSearch", `**WebSearch** ${item.query}`);
        break;
      case "imageView":
        this.toolUse(item, "ViewImage", `**ViewImage** \`${item.path}\``);
        break;
      case "collabAgentToolCall":
        this.toolUse(
          item,
          "Agent",
          `**Agent** ${item.tool}${item.prompt ? `\n\n> ${item.prompt}` : ""}`,
        );
        break;
      case "subAgentActivity":
        this.subagentActivity(item);
        break;
    }
  }

  private itemCompleted(item: ThreadItem): void {
    switch (item.type) {
      case "agentMessage": {
        // The text deltas did not carry: the rest of the item's text.
        const rest = item.text.slice(this.itemText.get(item.id) ?? 0);
        if (rest.trim()) this.text(item.id, rest);
        break;
      }
      case "reasoning": {
        const text = (item.summary.length ? item.summary : item.content).join("\n\n").trim();
        const started = this.itemStartedAt.get(item.id);
        if (text) {
          this.emit("event", {
            kind: "thinking",
            content: text,
            ...(started !== undefined && { durationMs: Date.now() - started }),
          });
        }
        break;
      }
      case "commandExecution": {
        const exit = item.exitCode ?? 0;
        const status = exit === 0 ? "" : ` (exit code ${exit})`;
        const output = item.aggregatedOutput ?? "";
        this.toolResult(
          item,
          `${output || (status ? "" : "(no output)")}${status}`,
          false,
          item.durationMs,
          commandResultDetails(item),
        );
        break;
      }
      case "fileChange":
        this.toolResult(
          item,
          item.status === "completed" ? "applied" : item.status,
          item.status !== "completed",
        );
        break;
      case "mcpToolCall":
        if (item.server === this.bridge?.name) {
          const content = item.result?.content as { text?: string }[] | undefined;
          this.toolResult(
            item,
            item.error?.message ?? content?.map((c) => c.text).join("\n") ?? "",
            !!item.error || item.status === "failed",
            item.durationMs,
            { rawOutput: item.error ?? item.result },
          );
          break;
        }
        this.toolResult(
          item,
          item.error
            ? `Error: ${item.error.message}`
            : JSON.stringify(item.result?.structuredContent ?? item.result?.content ?? "done"),
          !!item.error,
          item.durationMs,
          {
            rawOutput: item.error ?? item.result,
            ...(item.status === "failed" && { status: "failed" }),
          },
        );
        break;
      case "dynamicToolCall": {
        const text = (item.contentItems ?? []).map((c) => c.text ?? "").join("\n");
        this.toolResult(item, text, item.success === false, item.durationMs, {
          rawOutput: item.contentItems,
        });
        break;
      }
      case "webSearch":
      case "imageView":
      case "collabAgentToolCall":
        this.toolResult(item, "done");
        break;
      case "contextCompaction":
        this.emit("event", { kind: "compact", content: "Context compacted" });
        break;
    }
  }

  // A subagent's card: its spawn starts it, its end ends it, and its
  // thread's items are the card's events. A subagent sent more work is the
  // same card going on.
  private subagentActivity(item: Extract<ThreadItem, { type: "subAgentActivity" }>): void {
    const taskId = item.agentThreadId;
    const description = item.agentPath.split("/").filter(Boolean).at(-1) ?? item.agentPath;
    const known = this.subagents.get(taskId);
    if (item.kind === "started" && !known) {
      this.subagents.set(taskId, { description, startedAt: Date.now(), lastText: "", done: false });
      this.emit("event", {
        kind: "subagent_start",
        content: description,
        subagent: {
          taskId,
          description,
          agentType: "subagent",
          taskType: "local_agent",
          status: "running",
          events: [],
        },
      });
    } else if ((item.kind === "completed" || item.kind === "interrupted") && known) {
      known.done = true;
      this.emit("event", {
        kind: "subagent_done",
        content: "",
        subagent: {
          taskId,
          description,
          status: item.kind === "completed" ? "completed" : "stopped",
          durationMs: Date.now() - known.startedAt,
          ...(known.lastText && { summary: known.lastText }),
        },
      });
    }
  }

  private onSubagentNotification(
    threadId: string,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const card = this.subagents.get(threadId);
    if (!card) return;
    const inner = (event: StreamEvent, details?: ToolDetails) => {
      const progress: StreamEvent = {
        kind: "subagent_progress",
        content: "",
        subagent: { taskId: threadId, description: "", _innerEvent: event },
      };
      if (details) emitTool(this, progress, details);
      else this.emit("event", progress);
    };
    const item = params.item as ThreadItem | undefined;
    if (method === "item/completed" && item?.type === "agentMessage" && item.text.trim()) {
      card.lastText = item.text.trim();
      inner({ kind: "text", content: card.lastText });
    } else if (method === "item/started" && item?.type === "commandExecution") {
      const command = commandText(item);
      const toolInput = commandInput(command);
      inner(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: `**Bash**\n${fenced(command, "bash")}`,
          ...(toolInput && { toolInput }),
          toolUseId: item.id,
          startedAt: Date.now(),
        },
        { sourceName: item.type, rawInput: toolInput },
      );
    } else if (method === "item/completed" && item?.type === "commandExecution") {
      inner(
        {
          kind: "tool_result",
          content: item.aggregatedOutput || "(no output)",
          toolUseId: item.id,
        },
        commandResultDetails(item),
      );
    }
  }

  // Context occupancy after each request: the last request's tokens less
  // its reasoning, which is not kept in context, over the effective window.
  private noteChildUsage(threadId: string, method: string, params: Record<string, unknown>) {
    if (method === "thread/tokenUsage/updated") {
      const turnId = z.uuid().safeParse(params.turnId).data;
      const usage = params.tokenUsage as ThreadTokenUsage | undefined;
      if (!turnId || !usage?.last) return;
      const state = this.childUsage.get(threadId) ?? {
        watermark: null,
        turns: new Map<string, Tokens>(),
      };
      const total = count(usage.total?.totalTokens);
      if (total !== null && state.watermark !== null && total <= state.watermark) return;
      const tokens = this.accountingTokens(usage.last);
      const previous = state.turns.get(turnId);
      state.watermark = total;
      state.turns.set(turnId, previous ? addTokens(previous, tokens) : tokens);
      this.childUsage.set(threadId, state);
    } else if (method === "turn/completed") {
      const turn = params.turn as CodexTurn;
      const state = this.childUsage.get(threadId);
      const tokens = state?.turns.get(turn.id);
      if (!tokens) return;
      state?.turns.delete(turn.id);
      const telemetry = turnTelemetry(
        "codex",
        "app-server",
        null,
        null,
        [usageFor(null, tokens)],
        [],
        turn.status,
        tokens.reasoningTokens ? "reasoning-present" : null,
        "subagent-turn",
      );
      this.emit("turnTelemetry", { ...telemetry, id: turn.id });
    }
  }

  private accountingTokens(last: ThreadTokenUsage["last"]) {
    return reportedTokens({
      inputTokens: uncachedInput(
        last.inputTokens,
        last.cachedInputTokens,
        last.cacheWriteInputTokens,
      ),
      outputTokens: last.outputTokens,
      cacheReadTokens: last.cachedInputTokens,
      cacheCreationTokens: last.cacheWriteInputTokens,
      reasoningTokens: last.reasoningOutputTokens,
    });
  }

  private noteTokens(usage: ThreadTokenUsage): void {
    const last = usage?.last;
    if (!last) return;
    const contextTokens = last.totalTokens - last.reasoningOutputTokens;
    if (usage.modelContextWindow && contextTokens > 0) {
      this.context = { tokens: contextTokens, window: usage.modelContextWindow };
      this.emit("context", this.context);
    }
    // The compact notification carries context occupancy in last.totalTokens
    // with zeroed accounting fields and a zero cumulative total.
    if (this.compacting && usage.total?.totalTokens === 0) return;
    const total = count(usage.total?.totalTokens);
    if (total !== null && this.usageWatermark !== null && total <= this.usageWatermark) return;
    this.usageWatermark = total;
    const tokens = this.accountingTokens(last);
    this.measuredTokens = this.measuredTokens ? addTokens(this.measuredTokens, tokens) : tokens;
    this.usage.input_tokens += tokens.inputTokens ?? 0;
    this.usage.output_tokens += tokens.outputTokens ?? 0;
    this.usage.cache_read_tokens += tokens.cacheReadTokens ?? 0;
    this.usage.cache_creation_tokens += tokens.cacheCreationTokens ?? 0;
  }

  // Updates are sparse: a missing window keeps the one seen last.
  private noteRateLimits(update: RateLimitSnapshot): void {
    this.rateLimits = {
      limitId: update.limitId ?? this.rateLimits?.limitId ?? null,
      primary: update.primary ?? this.rateLimits?.primary ?? null,
      secondary: update.secondary ?? this.rateLimits?.secondary ?? null,
      planType: update.planType ?? this.rateLimits?.planType ?? null,
    };
    this.emit("quota", this.rateLimits);
  }

  getContextUsage(): Promise<Record<string, unknown> | null> {
    const c = this.context;
    if (!c) return Promise.resolve(null);
    return Promise.resolve({
      totalTokens: c.tokens,
      maxTokens: c.window,
      percentage: (c.tokens / c.window) * 100,
      model: this.config.model,
    });
  }

  async getUsageInfo(): Promise<Record<string, unknown> | null> {
    const limits = this.rateLimits ?? (await readCodexRateLimits(this.env()));
    if (!limits) return null;
    const rate_limits: Record<string, unknown> = {};
    for (const w of [limits.primary, limits.secondary]) {
      if (!w) continue;
      rate_limits[windowType(w)] = {
        utilization: w.usedPercent,
        resets_at: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : undefined,
      };
    }
    return { rate_limits, ...(limits.planType && { subscription_type: limits.planType }) };
  }

  getState(): SessionState {
    return {
      sessionId: this.sessionId,
      config: { ...this.config },
      usage: { ...this.usage },
    };
  }

  static fromState<T extends CodexSession>(
    this: new (config: SessionConfig, models?: () => readonly ModelOption[]) => T,
    state: SessionState,
    models?: () => readonly ModelOption[],
  ): T {
    const session = new this(state.config, models);
    session.sessionId = state.sessionId;
    session.usage = { ...state.usage };
    return session;
  }
}

// A backend error codex passes on as the response body: its message.
function errorText(message: string | undefined): string {
  if (!message) return "Turn failed";
  try {
    const body = JSON.parse(message) as { detail?: unknown; error?: { message?: unknown } };
    const text = body.detail ?? body.error?.message;
    if (typeof text === "string") return text;
  } catch {
    // plain text
  }
  return message;
}

// The panel's limit types: a window of up to a day is the short one.
function windowType(w: RateLimitWindow): "five_hour" | "seven_day" {
  return (w.windowDurationMins ?? 0) <= 24 * 60 ? "five_hour" : "seven_day";
}

function commandInput(command: string): ToolInput | undefined {
  return command.trim() ? { tool: "Bash", command } : undefined;
}

function commandResultDetails(
  item: Extract<ThreadItem, { type: "commandExecution" }>,
): ToolDetails {
  const failed =
    (item.exitCode ?? 0) !== 0 || item.status === "failed" || item.status === "declined";
  return {
    rawOutput: { output: item.aggregatedOutput, exitCode: item.exitCode },
    ...(item.durationMs != null && { durationMs: item.durationMs }),
    ...(failed && { status: "failed" }),
  };
}

// What the model ran, without the shell codex wraps it in.
function commandText(item: Extract<ThreadItem, { type: "commandExecution" }>): string {
  const actions = item.commandActions ?? [];
  if (actions.length === 1) return actions[0].command;
  const wrapped = /^\/bin\/(?:ba|z)?sh -lc '(.*)'$/s.exec(item.command);
  return wrapped ? wrapped[1].replace(/'\\''/g, "'") : item.command;
}

function changeList(changes: Array<{ path: string; kind: { type: string } }>): string {
  const mark = (t: string) => (t === "add" ? "+" : t === "delete" ? "-" : "~");
  return changes.map((c) => `${mark(c.kind.type)} ${c.path}`).join("\n");
}

// The account's Codex limits without a turn: account/rateLimits/read on a
// short-lived app-server costs no quota. Null without a ChatGPT login.
export async function readCodexRateLimits(
  env: NodeJS.ProcessEnv = process.env,
  launch?: NativeLaunch,
): Promise<RateLimitSnapshot | null> {
  let client: AppServerClient | null = null;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000).unref());
  const read = async () => {
    const transport = CodexSession.hooks?.transport
      ? null
      : spawnAppServer({
          cwd: os.tmpdir(),
          env: proxyEnv(launch?.proxy, { ...env, ...launch?.runtimeEnv }),
          executable: launch?.executable,
          args: launch?.args && [...launch.args],
        });
    if (!transport) return null;
    client = new AppServerClient(transport, {
      notification: () => {},
      request: () => Promise.reject(new Error("not answered")),
      close: () => {},
    });
    await client.initialize();
    const res = await client.request<{ rateLimits: RateLimitSnapshot }>(
      "account/rateLimits/read",
      {},
    );
    return res.rateLimits;
  };
  try {
    return await Promise.race([read(), timeout]);
  } catch {
    return null;
  } finally {
    (client as AppServerClient | null)?.close();
  }
}
