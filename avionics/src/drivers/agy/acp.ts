import { agyBinary } from "./executable";
import { type Transport } from "../../transport/json-rpc";
import { spawnJsonRpc } from "../../platform/json-rpc-process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { StringDecoder } from "node:string_decoder";

export interface AgyRetryInfo {
  attempt: number;
  reason: string;
  delay: string;
}

// agy acp emits no ACP notification while retrying a model call; its log
// records lines like:
//   I1210 14:03:41.126 112132 machine_generate.go:597] Run: attempt 1 failed (request failed: stream idle timeout (5m0s): context deadline exceeded), retrying in 4s
export function parseAgyRetryLog(line: string): AgyRetryInfo | null {
  const m = /Run: attempt (\d+) failed \((.+)\), retrying in (\S+)\s*$/.exec(line);
  if (!m) return null;
  const attempt = Number(m[1]);
  if (!Number.isFinite(attempt) || attempt <= 0) return null;
  let reason = m[2]
    .replace(/^(?:request failed|stream reading error):\s*/i, "")
    .replace(/Post "[^"]+":\s*/g, "")
    .replace(/:\s*context deadline exceeded$/i, "")
    .trim();
  if (reason.length > 160) reason = reason.slice(0, 157) + "...";
  const delay = formatRetryDelay(m[3]);
  return { attempt, reason: reason || "transient error", delay };
}

function formatRetryDelay(raw: string): string {
  const sec = /^(\d+(?:\.\d+)?)s$/.exec(raw);
  if (sec) return `${Math.max(1, Math.round(Number(sec[1])))}s`;
  return raw;
}

export interface LogTailer {
  drain(flushAll?: boolean): void;
  stop(): void;
}

export function createLogTailer(file: string, onLine: (line: string) => void): LogTailer {
  let stopped = false;
  let offset = 0;
  let carry = "";
  const decoder = new StringDecoder("utf8");
  return {
    drain(flushAll = false) {
      if (stopped) return;
      let fd: number | null = null;
      try {
        const size = fs.statSync(file).size;
        if (size < offset) {
          offset = 0;
          carry = "";
          decoder.end();
        }
        if (size <= offset) {
          if (flushAll) {
            const tail = (carry + decoder.end()).replace(/\r$/, "");
            carry = "";
            if (tail) onLine(tail);
          }
          return;
        }
        fd = fs.openSync(file, "r");
        const maxChunks = flushAll ? 256 : 16;
        for (let i = 0; i < maxChunks && offset < size; i++) {
          const chunk = Buffer.alloc(Math.min(size - offset, 64 * 1024));
          const n = fs.readSync(fd, chunk, 0, chunk.length, offset);
          if (n <= 0) break;
          offset += n;
          const text = carry + decoder.write(chunk.subarray(0, n));
          const lines = text.split("\n");
          carry = lines.pop() ?? "";
          for (const raw of lines) {
            const line = raw.replace(/\r$/, "");
            if (line) onLine(line);
          }
        }
        if (flushAll) {
          const tail = (carry + decoder.end()).replace(/\r$/, "");
          carry = "";
          if (tail) onLine(tail);
        }
      } catch {
        // file not created yet or removed
      } finally {
        if (fd !== null) fs.closeSync(fd);
      }
    },
    stop() {
      stopped = true;
    },
  };
}

export function spawnAgy(opts: {
  cwd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  onLogLine?: (line: string) => void;
  executable?: string;
}): Transport {
  if (process.env.VITEST && !opts.executable) throw new Error("a test reached the real agy");
  const binary = opts.executable ?? agyBinary();
  let logDir: string | undefined;
  let tailer: LogTailer | undefined;
  const args = ["acp", ...opts.args];
  if (opts.onLogLine) {
    try {
      logDir = fs.mkdtempSync(path.join(os.tmpdir(), "avionics-agy-log-"));
      const logFile = path.join(logDir, "acp.log");
      tailer = createLogTailer(logFile, opts.onLogLine);
      args.push("--log-file", logFile);
    } catch {
      /* agy can still stream without the sideband log */
    }
  }
  const removeLog = () => {
    if (logDir) {
      try {
        fs.rmSync(logDir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  };
  let transport: Transport;
  try {
    transport = spawnJsonRpc(binary, args, {
      cwd: opts.cwd,
      env: opts.env,
      versioned: true,
      label: "agy acp",
    });
  } catch (error) {
    removeLog();
    throw error;
  }
  if (!tailer) return transport;
  const log = tailer;
  const timer = setInterval(() => log.drain(), 1_000);
  timer.unref();
  const stopLog = () => {
    clearInterval(timer);
    log.stop();
  };
  transport.onClose(() => {
    log.drain(true);
    stopLog();
    removeLog();
  });
  void transport.exited?.then(removeLog);
  return {
    ...transport,
    drainLog: () => log.drain(),
    close: (graceful) => {
      stopLog();
      transport.close(graceful);
    },
  };
}

export interface ContentBlock {
  type: string;
  text?: string;
}

export interface ToolCallContent {
  type: string;
  content?: ContentBlock;
  path?: string;
  oldText?: string | null;
  newText?: string;
}

export interface ToolCall {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: "pending" | "in_progress" | "completed" | "failed";
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: ToolCallContent[];
  locations?: Array<{ path: string; line?: number }>;
  // agy's own: its tool's name, arguments and optional metadata (e.g. autoReview).
  name?: string;
  args?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export type SessionUpdate =
  | { sessionUpdate: "user_message_chunk"; content: ContentBlock }
  | { sessionUpdate: "agent_message_chunk"; content: ContentBlock }
  | { sessionUpdate: "agent_thought_chunk"; content: ContentBlock }
  | ({ sessionUpdate: "tool_call" } & ToolCall)
  | ({ sessionUpdate: "tool_call_update" } & ToolCall)
  | {
      sessionUpdate: "plan";
      entries: Array<{ content: string; status: string; priority?: string }>;
    }
  | {
      sessionUpdate: "available_commands_update";
      availableCommands: Array<{ name: string; description?: string; input?: { hint?: string } }>;
    }
  | { sessionUpdate: "config_option_update"; configOptions: ConfigOption[] }
  | { sessionUpdate: "session_info_update"; title?: string }
  | { sessionUpdate: "current_mode_update"; currentModeId?: string }
  | { sessionUpdate: "usage_update"; used?: number; size?: number };

export interface ConfigOption {
  id: string;
  currentValue?: string;
  options?: Array<{ value: string; name?: string }>;
}

export interface PromptUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface PromptResponse {
  stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
  usage?: PromptUsage;
}

export interface AvailableModel {
  modelId: string;
  name?: string;
}

export interface SessionResponse {
  sessionId?: string;
  configOptions?: ConfigOption[];
  models?: {
    availableModels?: AvailableModel[];
    currentModelId?: string;
  };
}
