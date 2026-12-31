import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import type { NativeHostSession } from "../drivers/host";
import type { NativeLaunch } from "../drivers/shared/launch";
import type { SessionConfig, SessionState, StreamEvent } from "../drivers/shared/session-state";
import type { NativeToolset } from "../drivers/shared/tools";
import type { HarnessRuntime } from "../harness/runtime";
import { NativeMcpSocket } from "../mcp/native-tools";
import type { Session } from "../session";
import type { AvionicsEvent, SessionSpec, UsageStats } from "../types";
import { EMPTY_USAGE } from "./driver";

function stream(event: AvionicsEvent): StreamEvent | undefined {
  switch (event.kind) {
    case "turn_telemetry":
    case "tool_progress":
    case "subagent_start":
    case "subagent_progress":
    case "subagent_done":
      return;
    case "tool_use": {
      const { toolInput, ...rest } = event;
      return {
        ...rest,
        toolInput: toolInput && {
          tool: toolInput.tool,
          file_path: toolInput.filePath,
          file_paths: toolInput.filePaths && [...toolInput.filePaths],
          command: toolInput.command,
          old_string: toolInput.oldString,
          new_string: toolInput.newString,
        },
      };
    }
    case "thinking_tokens":
      return { ...event, content: "" };
    case "text":
    case "thinking":
      return event.streamed && event.kind === "text" ? undefined : event;
    case "error":
      // The host wire format carries the message only.
      return { kind: event.kind, content: event.content };
    default:
      return event;
  }
}

export class AcpNativeSession extends EventEmitter implements NativeHostSession {
  private session?: Session;
  private panel: NativeToolset | null = null;
  private socket?: NativeMcpSocket;
  private launch: NativeLaunch = {};
  private running = false;
  private generation = 0;
  private closing?: Promise<void>;
  private totals: UsageStats;
  sessionId: string | null;

  constructor(
    private config: SessionConfig,
    private readonly harnesses: HarnessRuntime,
    state?: SessionState,
  ) {
    super();
    this.sessionId = state?.sessionId ?? null;
    const usage = state?.usage;
    this.totals = usage
      ? {
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_tokens,
          cacheCreationTokens: usage.cache_creation_tokens,
          turns: usage.turns,
          durationMs: usage.duration_ms,
        }
      : EMPTY_USAGE;
  }

  get usage(): SessionState["usage"] {
    const value = this.session?.state().usage ?? this.totals;
    return {
      input_tokens: value.inputTokens,
      output_tokens: value.outputTokens,
      cache_read_tokens: value.cacheReadTokens,
      cache_creation_tokens: value.cacheCreationTokens,
      turns: value.turns,
      duration_ms: value.durationMs,
    };
  }

  get isRunning(): boolean {
    return this.running;
  }
  get runState() {
    return this.running ? ("working" as const) : ("idle" as const);
  }

  getState(): SessionState {
    return {
      sessionId: this.session?.snapshot().sessionId ?? this.sessionId,
      config: this.config,
      usage: this.usage,
    };
  }

  setPanelTools(tools: NativeToolset | null): void {
    this.panel = tools;
  }

  setLaunch(launch: NativeLaunch): void {
    if (!isDeepStrictEqual(launch, this.launch)) this.close();
    this.launch = launch;
  }

  setModel(model: string): void {
    const routes = this.harnesses.customModels();
    const previous = routes.find((route) => route.id === this.config.model);
    const next = routes.find((route) => route.id === model);
    if (!previous || !next || previous.driver !== next.driver)
      throw new Error("ACP model belongs to a different harness");
    this.config = { ...this.config, model };
  }

  private close(): void {
    this.generation++;
    const session = this.session;
    this.session = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    if (session) {
      const state = session.snapshot();
      this.sessionId = state.sessionId;
      this.totals = state.usage ?? this.totals;
      this.closing = session.close();
      void this.closing.catch(() => {});
    }
  }

  abort(): void {
    this.close();
  }
  stopped(): Promise<void> | undefined {
    return this.closing;
  }
  async interrupt(): Promise<boolean> {
    if (!this.running) return false;
    return (await this.session?.interrupt()) ?? false;
  }

  private async open(generation: number): Promise<Session> {
    const route = this.harnesses.customModels().find((item) => item.id === this.config.model);
    if (!route || !this.harnesses.status(route.driver).available)
      throw new Error("ACP harness unavailable");
    const driver = this.harnesses.acp(route.driver);
    if (!driver) throw new Error("ACP harness unavailable");
    const socket = new NativeMcpSocket(
      () =>
        this.panel && {
          ...this.panel,
          tools: this.panel.tools.filter((tool) => !tool.subagentRefusal),
        },
      undefined,
      undefined,
      false,
    );
    this.socket = socket;
    await socket.listen();
    if (this.generation !== generation) throw new Error("ACP startup stopped");
    const command = socket.command("panel");
    const spec: SessionSpec = {
      driver: route.driver,
      cwd: this.config.cwd,
      model: route.model,
      systemPrompt:
        [this.config.systemPrompt, this.panel?.instructions].filter(Boolean).join("\n\n") ||
        undefined,
    };
    // The configured driver already owns its argv. The host retains it in the
    // launch options to recognize when the user changes it between turns.
    const { args: _args, ...options } = this.launch;
    const launch = {
      ...options,
      mcpServers: {
        ...this.launch.mcpServers,
        panel: { transport: "stdio" as const, command: command.command, args: command.args },
      },
    };
    const session = this.sessionId
      ? driver.resume(
          { driver: route.driver, spec, sessionId: this.sessionId, usage: this.totals },
          launch,
        )
      : driver.open(spec, launch);
    this.session = session;
    session.on((event) => {
      if (this.session !== session) return;
      const next = stream(event);
      if (next) this.emit("event", next);
    });
    return session;
  }

  async send(text: string, images: string[] = []): Promise<void> {
    if (this.running) throw new Error("ACP session is busy");
    this.running = true;
    this.emit("runState", "working");
    const generation = this.generation;
    try {
      await this.closing;
      if (this.generation !== generation) return;
      const session = this.session ?? (await this.open(generation));
      const model = this.harnesses
        .customModels()
        .find((route) => route.id === this.config.model)?.model;
      if (model !== undefined && model !== session.snapshot().spec.model)
        await session.configure({ model });
      const handle = session.send({
        text,
        attachments: images.map((path) => ({ kind: "image", path })),
      });
      await handle.result;
      if (this.session === session) this.sessionId = session.snapshot().sessionId;
    } catch (error) {
      if (this.generation === generation) {
        this.close();
        this.emit("event", {
          kind: "error",
          content: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      this.running = false;
      this.emit("runState", "idle");
    }
  }
}
