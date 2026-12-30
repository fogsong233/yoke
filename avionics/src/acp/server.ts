import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Avionics, AvionicsSession, OpenSpec } from "../avionics";
import type { AvionicsEvent } from "../types";
import type { TurnHandle } from "../session";
import { toolResultStatus } from "../turn-state";
import { asRecord, JsonRpcClient, RpcRequestError, type Transport } from "../transport/json-rpc";
import { ACP_PROTOCOL_VERSION } from "./connection";
import type { ApprovalHandler } from "./permissions";

export type { Transport as AcpTransport, RpcMessage as AcpMessage } from "../transport/json-rpc";

export interface AcpServerOptions {
  readonly avionics: Avionics;
  /** The peer must request this exact absolute cwd and an empty list of MCP servers. */
  readonly spec: OpenSpec;
  /** Delegate driver approval requests to this trusted peer instead of the host handler. */
  readonly forwardPermissions?: boolean;
  readonly maxSessions?: number;
}

export interface AcpServer {
  close(): Promise<void>;
}

interface ClientSession {
  readonly session: AvionicsSession;
  active?: { controller: AbortController; started: Promise<TurnHandle> };
  closing?: Promise<void>;
}

function promptText(blocks: unknown) {
  if (!Array.isArray(blocks) || !blocks.length)
    throw new RpcRequestError("session/prompt", { code: -32602, message: "Missing prompt" });
  return blocks
    .map((block) => {
      const { type, text } = asRecord(block);
      if (type !== "text" || typeof text !== "string")
        throw new RpcRequestError("session/prompt", {
          code: -32602,
          message: "Only text prompts are supported",
        });
      return text;
    })
    .join("");
}

function toolContent(text?: string) {
  return text === undefined ? undefined : [{ type: "content", content: { type: "text", text } }];
}

function update(event: AvionicsEvent) {
  if ((event.kind === "text" || event.kind === "thinking") && event.streamed) return;
  switch (event.kind) {
    case "text":
    case "text_delta":
      return {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: event.content },
      };
    case "thinking":
    case "thinking_delta":
      return {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: event.content },
      };
    case "tool_use":
      if (!event.toolUseId) return;
      return {
        sessionUpdate: "tool_call",
        toolCallId: event.toolUseId,
        name: event.sourceName,
        title: event.toolName,
        status: event.status ?? "in_progress",
        rawInput: event.rawInput,
      };
    case "tool_progress":
      return {
        sessionUpdate: "tool_call_update",
        toolCallId: event.toolUseId,
        name: event.sourceName,
        title: event.toolName,
        status: event.status,
        rawInput: event.rawInput,
        rawOutput: event.rawOutput,
        content: toolContent(event.content),
      };
    case "tool_result":
      if (!event.toolUseId) return;
      return {
        sessionUpdate: "tool_call_update",
        toolCallId: event.toolUseId,
        name: event.sourceName,
        title: event.toolName,
        status: toolResultStatus(event) === "completed" ? "completed" : "failed",
        rawInput: event.rawInput,
        rawOutput: event.rawOutput,
        content: toolContent(event.content),
      };
  }
}

function forwardApproval(
  rpc: JsonRpcClient,
  sessionId: string,
  sessions: Map<string, ClientSession>,
): ApprovalHandler {
  return async (request, signal) => {
    const entry = sessions.get(sessionId);
    const active = entry?.active;
    if (!active || entry.closing) return null;
    // A driver may request permission before dispatch returns its turn handle.
    // Subscribe (including the synchronous backlog) before forwarding that request.
    await active.started;
    if (active.controller.signal.aborted || signal.aborted || entry.active !== active) return null;
    const result = await rpc
      .request<unknown>(
        "session/request_permission",
        {
          sessionId,
          toolCall: {
            toolCallId: request.toolUseId,
            name: request.sourceName,
            title: request.title ?? request.sourceName,
            rawInput: request.rawInput,
          },
          options: request.options,
        },
        { signal: AbortSignal.any([signal, active.controller.signal]) },
      )
      .catch(() => undefined);
    const { outcome, optionId } = asRecord(asRecord(result).outcome);
    if (
      active.controller.signal.aborted ||
      signal.aborted ||
      entry.active !== active ||
      entry.closing ||
      outcome !== "selected"
    )
      return null;
    return request.options.find((option) => option.optionId === optionId);
  };
}

export function createAcpServer(transport: Transport, options: AcpServerOptions): AcpServer {
  const { avionics, spec, maxSessions = 32 } = options;
  if (!isAbsolute(spec.cwd)) throw new Error("ACP requires an absolute working directory");
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1)
    throw new RangeError("Expected a positive session limit");

  const sessions = new Map<string, ClientSession>();
  let initialized = false;
  const closeSession = (sessionId: string) => {
    const entry = sessions.get(sessionId);
    if (!entry) return Promise.resolve();
    return (entry.closing ??= entry.session.close().finally(() => sessions.delete(sessionId)));
  };
  const release = async () => {
    await Promise.allSettled(Array.from(sessions.keys(), closeSession));
  };

  const prompt = async (sessionId: string, blocks: unknown) => {
    const entry = sessions.get(sessionId);
    if (!entry || entry.closing)
      throw new RpcRequestError("session/prompt", { code: -32002, message: "Unknown session" });
    if (entry.active)
      throw new RpcRequestError("session/prompt", { code: -32600, message: "Session is busy" });
    const text = promptText(blocks);
    const controller = new AbortController();
    const started = Promise.resolve().then(() =>
      entry.session.dispatch({ text }, { signal: controller.signal, cancellation: "interrupt" }),
    );
    entry.active = { controller, started };
    const send = (update: object) => rpc.notify("session/update", { sessionId, update });
    let unsubscribe: (() => void) | undefined;
    try {
      const turn = await started;
      let streamed = false;
      unsubscribe = turn.on((event) => {
        if (controller.signal.aborted || entry.closing) return;
        const chunk = update(event);
        if (chunk) {
          try {
            send(chunk);
          } catch {
            controller.abort();
            return;
          }
        }
        if ((event.kind === "text" || event.kind === "text_delta") && event.content)
          streamed = true;
      });
      const result = await turn.result;
      if (result.interrupted || controller.signal.aborted || entry.closing)
        return { stopReason: "cancelled" };
      if (result.error !== undefined) throw new Error(result.error);
      if (!streamed && result.content)
        send({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: result.content },
        });
      if (result.context)
        send({
          sessionUpdate: "usage_update",
          used: result.context.tokens,
          size: result.context.window,
        });
      return { stopReason: "end_turn" };
    } catch (error) {
      if (controller.signal.aborted || entry.closing) return { stopReason: "cancelled" };
      throw error;
    } finally {
      unsubscribe?.();
      entry.active = undefined;
      controller.abort();
    }
  };

  const rpc = new JsonRpcClient(transport, {
    request: async (method, params) => {
      if (method === "initialize") {
        if (
          initialized ||
          typeof params.protocolVersion !== "number" ||
          !Number.isSafeInteger(params.protocolVersion) ||
          params.protocolVersion < 1
        )
          throw new RpcRequestError(method, { code: -32602, message: "Invalid initialization" });
        initialized = true;
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: { sessionCapabilities: { close: {} } },
          authMethods: [],
        };
      }
      if (!initialized)
        throw new RpcRequestError(method, { code: -32600, message: "Initialize ACP first" });
      switch (method) {
        case "session/new": {
          if (
            params.cwd !== spec.cwd ||
            !Array.isArray(params.mcpServers) ||
            params.mcpServers.length ||
            params.systemPrompt != null ||
            params.additionalDirectories != null
          )
            throw new RpcRequestError(method, {
              code: -32602,
              message: "Only the configured workspace and tools are available",
            });
          if (sessions.size >= maxSessions)
            throw new RpcRequestError(method, { code: -32603, message: "Session limit reached" });
          const sessionId = randomUUID();
          const launch = options.forwardPermissions
            ? { approve: forwardApproval(rpc, sessionId, sessions) }
            : undefined;
          sessions.set(sessionId, { session: avionics.open(spec, launch) });
          return { sessionId };
        }
        case "session/prompt":
        case "session/close":
          if (typeof params.sessionId !== "string")
            throw new RpcRequestError(method, { code: -32602, message: "Missing session id" });
          if (method === "session/prompt") return prompt(params.sessionId, params.prompt);
          await closeSession(params.sessionId);
          return {};
        default:
          throw new RpcRequestError(method, { code: -32601, message: "Method not found" });
      }
    },
    notification(method, params) {
      if (method === "session/cancel" && typeof params.sessionId === "string")
        sessions.get(params.sessionId)?.active?.controller.abort();
    },
    close: () => void release(),
  });
  return {
    close() {
      if (rpc.closed === null) rpc.close();
      return release();
    },
  };
}
