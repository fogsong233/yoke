import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { abortable } from "../lifetime";
import { RpcRequestError } from "../transport/json-rpc";
import type { DriverId } from "../types";

const option = z.object({
  optionId: z.string().min(1),
  name: z.string(),
  kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
});

const request = z.object({
  sessionId: z.string().min(1),
  toolCall: z.object({
    toolCallId: z.string().min(1),
    name: z.string().nullish(),
    title: z.string().nullish(),
    rawInput: z.unknown().optional(),
  }),
  options: z.array(option).min(1),
});

export type ApprovalOption = Readonly<z.infer<typeof option>>;

export interface ApprovalTool {
  /** ACP name only. Display text is never promoted to a tool identifier. */
  readonly sourceName?: string;
  readonly title?: string;
  readonly rawInput?: unknown;
}

export interface ApprovalRequest extends ApprovalTool {
  readonly driver: DriverId;
  readonly sessionId: string;
  readonly toolUseId: string;
  readonly options: readonly ApprovalOption[];
}

export type ApprovalDecision = { readonly optionId: string } | null | undefined;
export type ApprovalHandler = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => ApprovalDecision | Promise<ApprovalDecision>;

const cancelled = { outcome: { outcome: "cancelled" } } as const;

interface ToolContext extends ApprovalTool {
  readonly done: boolean;
}

export class AcpPermissions {
  private readonly pending = new Map<
    string,
    { request: ApprovalRequest; controller: AbortController }
  >();
  private closed = false;

  constructor(
    private readonly driver: DriverId,
    private readonly sessionId: string | null,
    private readonly approve: ApprovalHandler,
    private readonly tool: (id: string) => ToolContext | undefined,
  ) {}

  get requests(): readonly ApprovalRequest[] {
    return Array.from(this.pending.values(), ({ request }) => request);
  }

  async answer(params: unknown, connection: AbortSignal) {
    if (this.closed || connection.aborted) return cancelled;
    const parsed = request.safeParse(params);
    if (!parsed.success || parsed.data.sessionId !== this.sessionId) return cancelled;
    const { sessionId, toolCall, options } = parsed.data;
    const toolUseId = toolCall.toolCallId;
    const tool = this.tool(toolUseId);
    const ids = new Set(options.map(({ optionId }) => optionId));
    if (tool?.done || this.pending.has(toolUseId) || ids.size !== options.length) return cancelled;

    const controller = new AbortController();
    const approval: ApprovalRequest = Object.freeze({
      driver: this.driver,
      sessionId,
      toolUseId,
      sourceName: toolCall.name ?? tool?.sourceName,
      title: toolCall.title ?? tool?.title,
      rawInput: toolCall.rawInput ?? tool?.rawInput,
      options: Object.freeze(options.map((entry) => Object.freeze(entry))),
    });
    this.pending.set(toolUseId, { request: approval, controller });
    const signal = AbortSignal.any([connection, controller.signal]);
    try {
      const decision = this.approve(approval, signal);
      const optionId = (await abortable(Promise.resolve(decision), signal))?.optionId;
      if (signal.aborted || optionId === undefined || !ids.has(optionId)) return cancelled;
      return { outcome: { outcome: "selected", optionId } };
    } catch {
      return cancelled;
    } finally {
      if (this.pending.get(toolUseId)?.controller === controller) this.pending.delete(toolUseId);
    }
  }

  update(toolUseId: string, patch: ApprovalTool): void {
    const current = this.pending.get(toolUseId)?.request;
    if (!current) return;
    if (
      (patch.sourceName !== undefined && patch.sourceName !== current.sourceName) ||
      (patch.title !== undefined && patch.title !== current.title) ||
      (patch.rawInput !== undefined && !isDeepStrictEqual(patch.rawInput, current.rawInput))
    )
      this.finish(toolUseId);
  }

  finish(toolUseId: string): void {
    const pending = this.pending.get(toolUseId);
    this.pending.delete(toolUseId);
    pending?.controller.abort();
  }

  close(): void {
    this.closed = true;
    for (const id of this.pending.keys()) this.finish(id);
  }
}

export function answerClientRequest(
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
  permissions?: AcpPermissions,
): Promise<unknown> {
  if (method === "session/request_permission")
    return permissions?.answer(params, signal) ?? Promise.resolve(cancelled);
  return Promise.reject(new RpcRequestError(method, { code: -32601, message: "Method not found" }));
}
