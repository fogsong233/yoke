import { Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, expect, it } from "vitest";
import {
  AcpConnection,
  createAcpDriver,
  createAcpServer,
  createAvionics,
  createClaudeDriver,
  type AcpTransport,
  type ApprovalHandler,
  type Driver,
} from "../src";
import { ClaudeSession } from "../src/drivers/claude/session";
import { pipe } from "./fixtures/acp-pipe";

const cleanup: Array<() => Promise<void> | void> = [];
const cwd = process.cwd();

afterEach(async () => {
  ClaudeSession.sdk = null;
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function client(transport: AcpTransport) {
  return createAcpDriver({
    id: "loopback",
    command: "local",
    capabilities: {
      steer: "none",
      effort: [],
      fastMode: false,
      attachments: [],
      mcp: [],
      backgroundTasks: false,
      scheduledWake: false,
      autoUpdate: false,
    },
    connect: () => transport,
  });
}

function relay(driver: Driver, approve?: ApprovalHandler) {
  const link = pipe();
  const avionics = createAvionics({ drivers: [driver] });
  const server = createAcpServer(link.server, {
    avionics,
    spec: { driver: driver.id, cwd },
    forwardPermissions: true,
  });
  const remote = client(link.client);
  const session = remote.open({ driver: remote.id, cwd }, { approve });
  cleanup.push(
    () => avionics.dispose(),
    () => server.close(),
    () => session.close(),
  );
  return session;
}

it("streams each Claude text and thought block once when the full block follows deltas", async () => {
  const delta = (delta: object) => ({
    type: "stream_event",
    event: { type: "content_block_delta", delta },
  });
  const block = (content: object) => ({ type: "assistant", message: { content: [content] } });
  const frames = [
    delta({ type: "thinking_delta", thinking: "plan" }),
    block({ type: "thinking", thinking: "plan" }),
    delta({ type: "text_delta", text: "do" }),
    delta({ type: "text_delta", text: "ne" }),
    block({ type: "text", text: "done" }),
    block({ type: "text", text: "!" }),
    { type: "result", subtype: "success", result: "done!" },
  ];
  ClaudeSession.sdk = {
    query: () =>
      ({
        [Symbol.asyncIterator]: () => Readable.from(frames)[Symbol.asyncIterator](),
        supportedCommands: () => Promise.resolve([]),
        close() {},
      }) as unknown as Query,
  };
  const turn = relay(createClaudeDriver()).send({ text: "start" });
  const chunks = [];
  for await (const event of turn) {
    if (event.kind === "text_delta" || event.kind === "thinking_delta") chunks.push(event);
  }
  expect(await turn.result).toMatchObject({ content: "done!", interrupted: false });
  expect(chunks).toEqual([
    { kind: "thinking_delta", content: "plan" },
    { kind: "text_delta", content: "do" },
    { kind: "text_delta", content: "ne" },
    { kind: "text_delta", content: "!" },
  ]);
});

it("forwards tool updates before a permission request in the same batch", async () => {
  const upstream = pipe();
  const sessionId = "inner";
  const toolCallId = "read";
  const rawInput = { path: "final" };
  const option = { optionId: "once", kind: "allow_once", name: "Allow once" };
  let decision: unknown;
  const agent = new AcpConnection(upstream.server, {
    request: async (method) => {
      switch (method) {
        case "initialize":
          return { protocolVersion: 1 };
        case "session/new":
          return { sessionId };
        case "session/prompt": {
          const update = (patch: object) =>
            agent.notify("session/update", { sessionId, update: { toolCallId, ...patch } });
          update({ sessionUpdate: "tool_call", title: "Read", rawInput: { path: "initial" } });
          update({ sessionUpdate: "tool_call_update", rawInput });
          decision = await agent.request("session/request_permission", {
            sessionId,
            toolCall: { toolCallId },
            options: [option],
          });
          update({ sessionUpdate: "tool_call_update", status: "completed" });
          return { stopReason: "end_turn" };
        }
        default:
          throw new Error(method);
      }
    },
  });
  cleanup.push(() => agent.close());
  const order: unknown[] = [];
  const session = relay(client(upstream.client), async (request) => {
    order.push({ permission: request.rawInput });
    await setImmediate();
    return option;
  });
  session.on((event) => {
    if (event.kind === "tool_use" || event.kind === "tool_progress") order.push(event.rawInput);
  });
  const result = await session.send({ text: "start" }).result;
  expect(result.error).toBeUndefined();
  expect(order).toEqual([{ path: "initial" }, rawInput, { permission: rawInput }]);
  expect(decision).toEqual({ outcome: { outcome: "selected", optionId: option.optionId } });
});
