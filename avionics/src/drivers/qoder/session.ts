import { launchDaemon } from "./daemon";
import { IdleReaper } from "../shared/idle-reaper";
import type { SessionConfig, SessionState, StreamEvent } from "../shared/session-state";
import { EventEmitter } from "node:events";
import { emitTool, type ToolDetails } from "../shared/tool-event";
import type { SDKMessage } from "@qodercn-ai/qodercn-agent-sdk";
import { formatToolUse, extractToolInput, toolResultText } from "../shared/events";
import { toolContent, type NativeToolset } from "../shared/tools";
import { proxyEnv } from "../../proxy";
import { sdkMcpServers, type NativeLaunch } from "../shared/launch";
import type { Daemon } from "@qodercn-ai/qodercn-agent-sdk";
import { qoderTelemetry } from "./telemetry";
import { hasInlineThinkMarkup, inspectRoute } from "../../fingerprint/route";
import { withTimeout } from "../../lifetime";

async function startQoderDaemon(launch?: NativeLaunch) {
  if (process.env.VITEST && !launch?.executable) throw new Error("Missing Qoder replay");
  const { startDaemon, qodercliAuth } = await import("@qodercn-ai/qodercn-agent-sdk");
  // MSYS2 login shells otherwise drop the node's PATH, including Node and npm.
  const inherited = launch
    ? proxyEnv(launch.proxy, { ...process.env, ...launch.runtimeEnv })
    : process.env;
  const env =
    process.platform === "win32" && !process.env.MSYS2_PATH_TYPE
      ? { ...inherited, MSYS2_PATH_TYPE: "inherit" }
      : launch
        ? inherited
        : undefined;
  // WebFetch uses the daemon's proxy settings even when the CLI inherits HTTPS_PROXY.
  const proxy = inherited.https_proxy || inherited.HTTPS_PROXY;
  const noProxy = inherited.no_proxy ?? inherited.NO_PROXY;
  return launchDaemon(
    async () => {
      const options = {
        launchMode: "process" as const,
        auth: qodercliAuth(),
        env,
        ...(launch?.executable && { pathToQoderCLIExecutable: launch.executable }),
        ...(launch?.startupTimeoutMs && { initializeTimeoutMs: launch.startupTimeoutMs }),
      };
      if (!proxy) return startDaemon(options);
      try {
        return await startDaemon({ ...options, proxy, noProxy });
      } catch (error) {
        if (
          noProxy === undefined ||
          !(error instanceof Error) ||
          error.message !== "daemon is missing required capability: daemon_proxy_bypass_v1"
        )
          throw error;
        return startDaemon(options);
      }
    },
    launch?.executable,
    launch?.args,
  );
}

const USAGE_TIMEOUT_MS = 30_000;
const USAGE_TIMEOUT = "Qoder CN did not report usage in time";

export async function readQoderUsage(launch?: NativeLaunch) {
  const daemon = await startQoderDaemon(launch);
  try {
    return await withTimeout(daemon.getUsageInfo(), USAGE_TIMEOUT_MS, USAGE_TIMEOUT);
  } finally {
    await daemon.stop();
  }
}

export class QoderSession extends EventEmitter {
  protected formatToolUse = formatToolUse;
  static replay: (() => AsyncIterable<SDKMessage>) | null = null;

  get usesInjectedRuntime(): boolean {
    return Boolean((this.constructor as typeof QoderSession).replay);
  }

  sessionId: string | null = null;
  usage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    turns: 0,
    duration_ms: 0,
  };
  private active: AbortController | null = null;
  private panel: NativeToolset | null = null;
  private launch?: NativeLaunch;
  private daemon?: Promise<Daemon>;
  private daemonGeneration = 0;
  private starts = 0;
  private verified?: Daemon;
  private readonly reaper = new IdleReaper(
    () => !!this.verified && !!this.daemon && !this.active,
    () => this.stopped(),
  );
  constructor(private config: SessionConfig) {
    super();
  }
  get isRunning() {
    return !!this.active;
  }
  get canReleaseHistory() {
    return !this.active && !this.daemon;
  }
  setIdleReapMs(ms: number): void {
    this.reaper.configure(ms);
  }
  get startupEpoch() {
    return this.starts;
  }
  setPanelTools(panel: NativeToolset | null) {
    this.panel = panel;
  }
  setLaunch(launch: NativeLaunch) {
    this.launch = launch;
  }
  async ready(): Promise<void> {
    if ((this.constructor as typeof QoderSession).replay) return;
    await this.acquire();
  }
  // Turns share one daemon until close, restart or the idle reaper retires it.
  private async acquire(): Promise<Daemon> {
    const generation = this.daemonGeneration;
    const check = () => {
      if (generation !== this.daemonGeneration) throw new Error("Qoder startup was stopped");
    };
    const previous = this.daemon;
    if (previous) {
      const instance = await previous.catch(() => undefined);
      check();
      if (instance?.state === "ready") return instance;
      if (this.daemon === previous) {
        this.daemon = undefined;
        await instance?.stop().catch(() => {});
      }
    }
    check();
    const next = (this.daemon ??= this.reaper.start(
      () => startQoderDaemon(this.launch),
      () => generation === this.daemonGeneration,
    ));
    try {
      const instance = await next;
      check();
      if (instance.state !== "ready") throw new Error("Qoder daemon is not ready");
      if (this.verified !== instance) {
        this.verified = instance;
        this.starts++;
      }
      this.reaper.refresh();
      return instance;
    } catch (error) {
      if (this.daemon === next) await this.stopped().catch(() => {});
      throw error;
    }
  }
  private stopping?: Promise<void>;

  async stopped(): Promise<void> {
    this.daemonGeneration++;
    this.verified = undefined;
    const daemon = this.daemon;
    this.daemon = undefined;
    if (!daemon) return this.stopping ?? Promise.resolve();
    const stop = (async () => {
      const instance = await daemon.catch(() => undefined);
      await instance?.stop();
    })();
    this.stopping = stop;
    try {
      await stop;
    } finally {
      if (this.stopping === stop) this.stopping = undefined;
    }
  }
  setModel(model: string) {
    this.config = { ...this.config, model };
  }
  getState(): SessionState {
    return { sessionId: this.sessionId, config: { ...this.config }, usage: { ...this.usage } };
  }
  static fromState<T extends QoderSession>(
    this: new (config: SessionConfig) => T,
    state: SessionState,
  ): T {
    const s = new this({ ...state.config });
    s.sessionId = state.sessionId;
    s.usage = { ...state.usage };
    return s;
  }
  // Like the other harnesses, abort ends the process too: hosts tear sessions down with it.
  abort() {
    this.active?.abort();
    void this.stopped().catch(() => {});
  }
  // An interrupt stops the turn and keeps the warm daemon for the next one.
  interrupt() {
    const running = this.isRunning;
    this.active?.abort();
    return Promise.resolve(running);
  }
  async getUsageInfo() {
    const warm = this.verified?.state === "ready" ? this.verified : undefined;
    const info = warm
      ? await withTimeout(warm.getUsageInfo(), USAGE_TIMEOUT_MS, USAGE_TIMEOUT)
      : await readQoderUsage(this.launch);
    if (!info) return null;
    return {
      subscription_type: ["Qoder CN", info.userType].filter(Boolean).join(" "),
      credits_remaining: info.userQuota?.remaining,
      credits_total: info.userQuota?.total,
    };
  }

  private async *run(prompt: string, abortController: AbortController) {
    const { query, tool, createSdkMcpServer } = await import("@qodercn-ai/qodercn-agent-sdk");
    const { cwd, systemPrompt, model, probeMode } = this.config;
    const panel = probeMode ? null : this.panel;
    const tools = panel?.tools.map((t) =>
      tool(t.name, t.description, t.shape, async (args: Record<string, unknown>) => {
        try {
          return { content: toolContent(t, await t.handler(args)) };
        } catch (e) {
          return { content: [{ type: "text" as const, text: String(e) }], isError: true };
        }
      }),
    );

    if (abortController.signal.aborted) return;
    const daemon = await this.acquire();
    if (abortController.signal.aborted) return;
    const q = query({
      prompt,
      options: {
        daemon,
        cwd,
        abortController,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        model: model?.startsWith("qoder/") ? model.slice("qoder/".length) : model,
        resume: this.sessionId ?? undefined,
        includePartialMessages: true,
        systemPrompt: {
          type: "preset",
          preset: "qodercli",
          append: [systemPrompt, panel?.instructions].filter(Boolean).join("\n\n"),
        },
        mcpServers: probeMode
          ? undefined
          : tools
            ? {
                ...sdkMcpServers(this.launch?.mcpServers),
                panel: createSdkMcpServer({ name: "panel", tools }),
              }
            : sdkMcpServers(this.launch?.mcpServers),
        allowedTools: probeMode ? [] : panel?.tools.map((t) => "mcp__panel__" + t.name),
        disallowedTools: probeMode
          ? [
              "Agent",
              "Bash",
              "Edit",
              "Write",
              "MultiEdit",
              "NotebookEdit",
              "Read",
              "Glob",
              "Grep",
              "WebFetch",
              "WebSearch",
            ]
          : panel?.tools.some((t) => t.subagentRefusal)
            ? ["Agent"]
            : undefined,
      },
    });
    try {
      yield* q;
    } finally {
      await q.close();
    }
  }
  async send(message: string) {
    if (this.active) throw new Error("Session is busy");
    const controller = new AbortController();
    this.active = controller;
    this.reaper.refresh();
    const start = Date.now();
    this.emit("runState", "working");
    const send = (event: StreamEvent) => this.emit("event", event);
    let terminal: StreamEvent = { kind: "error", content: "Qoder CN closed without a result" };
    const pending = new Map<string, number>();
    const finishTool = (
      toolUseId: string | undefined,
      content: string,
      isError: boolean | undefined,
      details: ToolDetails,
    ) => {
      const startTime = toolUseId ? pending.get(toolUseId) : undefined;
      if (toolUseId) pending.delete(toolUseId);
      emitTool(
        this,
        {
          kind: "tool_result",
          toolUseId,
          content,
          isError,
          durationMs: startTime === undefined ? undefined : Date.now() - startTime,
        },
        details,
      );
    };
    let streamed = false;
    let step = 0;
    const requestedModel = this.config.model;
    const observed = new Set<string>();
    let reasoningObserved = false;
    let replySample = "";
    let inlineThinkMarkup = false;
    const noteReply = (chunk: string) => {
      if (inlineThinkMarkup || replySample.length >= 4096) return;
      replySample += chunk.slice(0, 4096 - replySample.length);
      if (hasInlineThinkMarkup(replySample)) inlineThinkMarkup = true;
    };
    try {
      for await (const f of (this.constructor as typeof QoderSession).replay?.() ??
        this.run(message, controller)) {
        if (controller.signal.aborted) break;
        this.emit("frame", f);
        if (f.type === "system" && f.subtype === "init") this.sessionId = f.session_id;
        if ("parent_tool_use_id" in f && f.parent_tool_use_id) continue;
        if (f.type === "stream_event" && f.event.type === "content_block_delta") {
          const d = f.event.delta as
            { type?: string; text?: string; thinking?: string } | undefined;
          if (d?.type === "text_delta" && d.text) {
            streamed = true;
            noteReply(d.text);
            send({ kind: "text_delta", content: d.text });
          }
          if (d?.type === "thinking_delta" && d.thinking) {
            reasoningObserved = true;
            send({ kind: "thinking_delta", content: d.thinking });
          }
        }
        if (f.type === "assistant" || f.type === "user") {
          if (f.type === "assistant" && f.message.model) observed.add(f.message.model);
          const blocks = f.message.content;
          if (!Array.isArray(blocks)) continue;
          for (const b of blocks) {
            if (b.type === "thinking" && typeof b.thinking === "string") {
              reasoningObserved = true;
              send({ kind: "thinking", content: b.thinking });
            }
            if (b.type === "text" && f.type === "assistant") {
              if (!streamed) {
                noteReply(b.text ?? "");
                send({ kind: "text_delta", content: b.text ?? "" });
              }
              streamed = false;
            }
            if (b.type === "tool_use") {
              const input = b.input as Record<string, unknown>;
              const call =
                b.name === "mcp_call" && typeof input?.toolName === "string"
                  ? { name: input.toolName, input: input.arguments }
                  : b;
              const startedAt = Date.now();
              if (b.id) pending.set(b.id, startedAt);
              emitTool(
                this,
                {
                  kind: "tool_use",
                  toolUseId: b.id,
                  toolName: call.name,
                  content: this.formatToolUse(call),
                  toolInput: extractToolInput(call),
                  startedAt,
                  step: ++step,
                },
                { rawInput: call.input, sourceName: call.name },
              );
            }
            if (b.type === "tool_result")
              finishTool(b.tool_use_id, toolResultText(b.content), b.is_error, {
                rawOutput: b.content,
              });
          }
        }
        if (f.type === "result") {
          this.sessionId = f.session_id;
          const route = inspectRoute({
            env: { ...process.env, ...this.launch?.runtimeEnv, ...this.config.providerEnv },
            proxy: this.launch?.proxy,
          });
          const telemetry = qoderTelemetry(f, requestedModel, observed, {
            route,
            reasoning: reasoningObserved ? "reasoning-present" : null,
            inlineThinkMarkup,
          });
          const [tokens] = telemetry.usage;
          this.usage.input_tokens += tokens.inputTokens ?? 0;
          this.usage.output_tokens += tokens.outputTokens ?? 0;
          this.usage.cache_read_tokens += tokens.cacheReadTokens ?? 0;
          this.usage.cache_creation_tokens += tokens.cacheCreationTokens ?? 0;
          this.emit("turnTelemetry", telemetry);
          terminal =
            f.is_error || f.subtype !== "success"
              ? { kind: "error", content: "result" in f ? f.result : f.errors.join("\n") }
              : { kind: "result", content: "" };
          break;
        }
      }
    } catch (e) {
      terminal = { kind: "error", content: "[Qoder CN] " + String(e) };
    } finally {
      for (const id of pending.keys())
        finishTool(
          id,
          controller.signal.aborted ? "Interrupted" : "Qoder CN closed without a tool result",
          true,
          { status: controller.signal.aborted ? "cancelled" : "incomplete" },
        );
      this.active = null;
      this.reaper.refresh();
      this.usage.turns++;
      this.usage.duration_ms += Date.now() - start;
      send(
        controller.signal.aborted ? { kind: "result", content: "", interrupted: true } : terminal,
      );
      this.emit("runState", "idle");
    }
  }
}
