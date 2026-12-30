import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  AcpConnection,
  createAcpDriver,
  createAgyDriver,
  createAvionics,
  type ApprovalHandler,
  type ApprovalDecision,
} from "../src";
import { AgySession } from "../src/drivers/agy/session";
import { pipe } from "./fixtures/acp-pipe";

const cleanup: Array<() => Promise<void> | void> = [];
const sessionId = "current";
const once = { optionId: "single", name: "Once", kind: "allow_once" };
const always = { optionId: "remember", name: "Always", kind: "allow_always" };
const cancelled = { outcome: { outcome: "cancelled" } };
const selected = { outcome: { outcome: "selected", optionId: once.optionId } };

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  AgySession.hooks = null;
});

function fixture() {
  const link = pipe();
  let start!: () => void;
  let finish!: (value: { stopReason: string }) => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const agent = new AcpConnection(link.server, {
    request: (method) => {
      switch (method) {
        case "initialize":
          return Promise.resolve({ protocolVersion: 1 });
        case "session/new":
          return Promise.resolve({ sessionId });
        case "session/prompt":
          start();
          return new Promise<{ stopReason: string }>((resolve) => {
            finish = resolve;
          });
        default:
          return Promise.reject(new Error(method));
      }
    },
    notification: (method) => {
      if (method === "session/cancel") finish({ stopReason: "cancelled" });
    },
  });
  cleanup.push(() => agent.close());
  const ask = (override: object = {}) =>
    agent.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "a" },
      options: [always, once],
      ...override,
    });
  const args: string[] = [];
  AgySession.hooks = {
    transport: (_session, flags) => {
      args.push(...flags);
      return link.client;
    },
    mcpServer: () => ({ name: "panel", command: "noop", args: [], env: [] }),
  };
  return {
    started,
    ask,
    agent,
    args,
    transport: link.client,
    end: () => finish({ stopReason: "end_turn" }),
    update: (patch: object) =>
      agent.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "tool_call_update", toolCallId: "a", ...patch },
      }),
  };
}

async function open(kind: "agy" | "acp", approve?: ApprovalHandler) {
  const rpc = fixture();
  const driver =
    kind === "agy"
      ? createAgyDriver()
      : createAcpDriver({
          id: kind,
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
          connect: () => rpc.transport,
        });
  const app = createAvionics({ drivers: [driver], approve });
  cleanup.push(() => app.dispose());
  const session = app.open({ driver: kind, cwd: process.cwd() });
  const turn = session.send({ text: "start" });
  await rpc.started;
  expect(rpc.args).toEqual([]);
  expect(session.capabilities.approval).toBe("prompt");
  return { ...rpc, turn, session };
}

for (const kind of ["acp", "agy"] as const) {
  it(`does not grant standalone ${kind} requests without an approval handler`, async () => {
    const { ask, end, turn, agent } = await open(kind);
    expect(await ask()).toEqual(cancelled);
    await expect(agent.request("terminal/create", { sessionId })).rejects.toMatchObject({
      error: { code: -32601 },
    });
    end();
    expect((await turn.result).error).toBeUndefined();
  });

  it(`cancels pending ${kind} decisions immediately even when the handler ignores abort`, async () => {
    let decide!: (decision: ApprovalDecision) => void;
    const approve = vi.fn<ApprovalHandler>(
      () =>
        new Promise<ApprovalDecision>((resolve) => {
          decide = resolve;
        }),
    );
    const { session, ask, turn } = await open(kind, approve);
    const pending = ask();
    await setImmediate();
    expect(session.state().pendingApprovals).toMatchObject([
      { driver: kind, sessionId, toolUseId: "a" },
    ]);
    expect(await ask()).toEqual(cancelled);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(await session.interrupt()).toBe(true);
    expect(approve.mock.calls[0][1].aborted).toBe(true);
    expect(session.state().pendingApprovals).toEqual([]);
    expect(await pending).toEqual(cancelled);
    decide(once);
    expect((await turn.result).interrupted).toBe(true);
    expect(await ask()).toEqual(cancelled);
    expect(approve).toHaveBeenCalledTimes(1);
  });
}

it("keeps host agy on its explicit one-time choice and never falls back to the first option", async () => {
  const { args, started, ask, end } = fixture();
  const host = new AgySession({ cwd: process.cwd() });
  cleanup.push(() => host.abort());
  const turn = host.send("start");
  await started;
  expect(args).toEqual(["--dangerously-skip-permissions"]);
  expect(await ask()).toEqual(selected);
  expect(await ask({ options: [always] })).toEqual(cancelled);
  end();
  await turn;
});

it("retains the original agy identifier and input for a sparse permission request", async () => {
  const approve = vi.fn<ApprovalHandler>(() => once);
  const { ask, update, end, turn } = await open("agy", approve);
  const rawInput = { Path: "notes.txt", Content: "hello" };
  const call = {
    name: "write_file",
    title: "File notes.txt",
    kind: "edit",
    args: rawInput,
    rawInput,
  };
  update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
  expect(await ask()).toEqual(selected);
  expect(approve.mock.calls[0][0]).toMatchObject({
    sourceName: "write_file",
    title: "File notes.txt",
    rawInput,
  });
  update({ ...call, status: "completed", rawOutput: {} });
  end();
  expect((await turn.result).error).toBeUndefined();
});

it("checks request identity, offered options and callback decisions before replying", async () => {
  const approve = vi
    .fn<ApprovalHandler>()
    .mockReturnValueOnce({ optionId: "unknown" })
    .mockImplementationOnce(() => {
      throw new Error("no answer");
    })
    .mockResolvedValueOnce(once);
  const { ask, end, turn } = await open("acp", approve);
  expect(await ask({ sessionId: "other" })).toEqual(cancelled);
  expect(await ask({ toolCall: {} })).toEqual(cancelled);
  expect(await ask({ options: [once, { ...always, optionId: once.optionId }] })).toEqual(cancelled);
  expect(await ask({ options: [{ ...once, kind: "unknown" }] })).toEqual(cancelled);
  expect(approve).not.toHaveBeenCalled();
  expect(await ask()).toEqual(cancelled);
  expect(await ask()).toEqual(cancelled);
  expect(await ask()).toEqual(selected);
  end();
  await turn.result;
});

it("merges sparse ACP tool frames, respects terminal states and resolves id-only requests from the active call", async () => {
  const approve = vi.fn<ApprovalHandler>(({ options }) =>
    options.find(({ kind }) => kind === "allow_once"),
  );
  const { turn, ask, update, end } = await open("acp", approve);
  update({
    sessionUpdate: "tool_call",
    name: "read",
    title: "Read docs",
    rawInput: { path: "one" },
  });
  update({
    status: "in_progress",
    rawInput: { path: "two" },
    rawOutput: { lines: 2 },
    content: [{ type: "content", content: { type: "text", text: "progress" } }],
  });
  expect(await ask()).toEqual(selected);
  expect(approve.mock.calls[0][0]).toMatchObject({ sourceName: "read", rawInput: { path: "two" } });
  expect(turn.state().tools).toMatchObject([{ status: "in_progress", content: "progress" }]);
  update({ status: "completed", rawInput: null, rawOutput: null });
  update({ status: "failed" });
  expect(await ask()).toEqual(cancelled);
  update({ sessionUpdate: "tool_call", toolCallId: "b", title: "Long" });
  end();
  const events = [];
  for await (const event of turn) events.push(event);
  expect(events.map(({ kind }) => kind)).toEqual([
    "tool_use",
    "tool_progress",
    "tool_result",
    "tool_use",
    "tool_result",
    "result",
  ]);
  expect(events[0]).toMatchObject({
    status: "pending",
    rawInput: { path: "one" },
    content: "Read docs",
  });
  expect(turn.state().tools).toMatchObject([
    {
      toolUseId: "a",
      toolName: "Read docs",
      sourceName: "read",
      status: "completed",
      content: "",
      rawInput: { path: "two" },
      rawOutput: { lines: 2 },
    },
    { toolUseId: "b", status: "incomplete" },
  ]);
});

it("separates labels from tool identifiers and cancels stale decisions on changed arguments", async () => {
  const approve = vi.fn<ApprovalHandler>(() => new Promise<never>(() => {}));
  const { ask, update, end, turn } = await open("acp", approve);
  update({ sessionUpdate: "tool_call", title: "read", rawInput: { path: "one" } });
  const pending = ask();
  update({ rawInput: { path: "one" } });
  await setImmediate();
  const [request, signal] = approve.mock.calls[0];
  expect(request.title).toBe("read");
  expect(request.sourceName).toBeUndefined();
  expect(signal.aborted).toBe(false);
  expect(turn.state().tools[0].status).toBe("pending");
  update({ rawInput: { path: "two" } });
  expect(await pending).toEqual(cancelled);
  expect(signal.aborted).toBe(true);
  end();
  await turn.result;
});

it("closes every unresolved decision when a prompt completes without waiting for the client", async () => {
  const approve = vi.fn<ApprovalHandler>(() => new Promise<never>(() => {}));
  const { ask, end, turn, session } = await open("acp", approve);
  const pending = ask();
  end();
  await turn.result;
  expect(await pending).toEqual(cancelled);
  expect(approve.mock.calls[0][1].aborted).toBe(true);
  expect(session.state().pendingApprovals).toEqual([]);
});

it.each([
  { status: "completed" },
  { status: "failed" },
  { status: "cancelled" },
  { rawInput: { path: "two" } },
])("revokes an approval on %j even without a preceding tool_call", async (patch) => {
  let decide!: (decision: ApprovalDecision) => void;
  const approve = vi
    .fn<ApprovalHandler>(() => once)
    .mockImplementationOnce(
      () =>
        new Promise<ApprovalDecision>((resolve) => {
          decide = resolve;
        }),
    );
  const { ask, update, end, turn, session } = await open("acp", approve);
  const rawInput = { path: "one" };
  const pending = ask({ toolCall: { toolCallId: "a", name: "read", rawInput } });
  update({ rawInput, status: "pending" });
  await setImmediate();
  const signal = approve.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  update(patch);
  await setImmediate();
  decide(once);
  expect(await pending).toEqual(cancelled);
  expect(signal.aborted).toBe(true);
  expect(session.state().pendingApprovals).toEqual([]);
  if ("status" in patch) {
    expect(await ask()).toEqual(cancelled);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(turn.state().tools).toMatchObject([{ toolUseId: "a", status: patch.status }]);
  } else {
    expect(await ask({ toolCall: { toolCallId: "a", rawInput: patch.rawInput } })).toEqual(
      selected,
    );
    expect(turn.state().tools).toEqual([]);
  }
  end();
  await turn.result;
  const events = [];
  for await (const event of turn) events.push(event.kind);
  expect(events).toEqual("status" in patch ? ["tool_result", "result"] : ["result"]);
});

it("revokes one approval when its tool finishes and leaves a concurrent request alone", async () => {
  const approve = vi.fn<ApprovalHandler>(() => new Promise<never>(() => {}));
  const { session, turn, ask, update } = await open("acp", approve);
  update({ sessionUpdate: "tool_call", title: "One" });
  update({ sessionUpdate: "tool_call", title: "Two", toolCallId: "b" });
  const first = ask();
  const second = ask({ toolCall: { toolCallId: "b" } });
  update({ status: "failed" });
  expect(await first).toEqual(cancelled);
  expect(approve.mock.calls.map(([, signal]) => signal.aborted)).toEqual([true, false]);
  expect(session.state().pendingApprovals).toMatchObject([{ toolUseId: "b" }]);
  await session.interrupt();
  expect(await second).toEqual(cancelled);
  await turn.result;
  expect(turn.state().tools).toMatchObject([{ status: "failed" }, { status: "cancelled" }]);
});
