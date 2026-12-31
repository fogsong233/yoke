import { codexBinary } from "./executable";
import { JsonRpcClient, type Transport } from "../../transport/json-rpc";
import { spawnJsonRpc } from "../../platform/json-rpc-process";
export {
  RpcRequestError,
  type RpcError,
  type RpcMessage,
  type Transport,
} from "../../transport/json-rpc";

export function spawnAppServer(opts: {
  cwd: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  executable?: string;
}): Transport {
  if (process.env.VITEST && !opts.executable)
    throw new Error("a test reached the real codex app-server");
  return spawnJsonRpc(opts.executable ?? codexBinary(), ["app-server", ...(opts.args ?? [])], {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    label: "codex app-server",
  });
}

export class AppServerClient extends JsonRpcClient {
  constructor(transport: Transport, handlers?: ConstructorParameters<typeof JsonRpcClient>[1]) {
    super(transport, { ...handlers, replyWhileClosing: true });
  }

  async initialize(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<void> {
    await this.request(
      "initialize",
      {
        clientInfo: { name: "yoke", version: "0" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
      options,
    );
    this.notify("initialized");
  }
}

export interface UserInput {
  type: "text";
  text: string;
  text_elements: never[];
}

export interface CodexThread {
  id: string;
  model?: string;
  modelProvider?: string;
}

export interface CodexThreadResponse {
  thread: CodexThread;
  model?: string;
  modelProvider?: string;
}

export interface CodexTurn {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  error: TurnError | null;
}

export type CodexErrorInfo = string | Record<string, unknown>;

export interface TurnError {
  message: string;
  codexErrorInfo: CodexErrorInfo | null;
  additionalDetails: string | null;
}

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ThreadTokenUsage {
  total: TokenUsageBreakdown;
  last: TokenUsageBreakdown;
  modelContextWindow: number | null;
}

export interface DynamicToolCallParams {
  threadId: string;
  turnId: string;
  callId: string;
  namespace: string | null;
  tool: string;
  arguments: unknown;
}

export interface DynamicToolCallResponse {
  contentItems: Array<{ type: "inputText"; text: string }>;
  success: boolean;
}

export type ThreadItem =
  | { type: "userMessage"; id: string; clientId: string | null; content: unknown[] }
  | { type: "agentMessage"; id: string; text: string }
  | { type: "reasoning"; id: string; summary: string[]; content: string[] }
  | {
      type: "commandExecution";
      id: string;
      command: string;
      commandActions: Array<{ type: string; command: string }>;
      status: "inProgress" | "completed" | "failed" | "declined";
      aggregatedOutput: string | null;
      exitCode: number | null;
      durationMs: number | null;
    }
  | {
      type: "fileChange";
      id: string;
      changes: Array<{ path: string; kind: { type: "add" | "delete" | "update" }; diff: string }>;
      status: "inProgress" | "completed" | "failed" | "declined";
    }
  | {
      type: "mcpToolCall";
      status: "inProgress" | "completed" | "failed";
      id: string;
      server: string;
      tool: string;
      arguments: unknown;
      result: { content: unknown[]; structuredContent: unknown } | null;
      error: { message: string } | null;
      durationMs: number | null;
    }
  | {
      type: "dynamicToolCall";
      id: string;
      namespace: string | null;
      tool: string;
      arguments: unknown;
      status: "inProgress" | "completed" | "failed";
      contentItems: Array<{ type: string; text?: string }> | null;
      success: boolean | null;
      durationMs: number | null;
    }
  | {
      type: "collabAgentToolCall";
      id: string;
      tool: string;
      status: string;
      receiverThreadIds: string[];
      prompt: string | null;
    }
  | {
      type: "subAgentActivity";
      id: string;
      kind: "started" | "interacted" | "interrupted" | "completed";
      agentThreadId: string;
      agentPath: string;
    }
  | { type: "webSearch"; id: string; query: string }
  | { type: "imageView"; id: string; path: string }
  | { type: "plan"; id: string; text: string }
  | { type: "contextCompaction"; id: string };
