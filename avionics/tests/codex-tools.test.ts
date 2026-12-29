import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CodexSession } from "../src/drivers/codex/session";
import type { RpcMessage, Transport } from "../src/drivers/codex/app-server";
import type { NativeTool } from "../src/drivers/shared/tools";

const read: NativeTool = {
  name: "read",
  description: "Read task",
  shape: { id: z.string() },
  handler: () => Promise.resolve("value"),
};
const report: NativeTool = {
  name: "report",
  description: "Report work",
  shape: {},
  handler: () => Promise.resolve("reported"),
};
const own = { workerReporting: false, instructions: "Own work", tools: [read] };
const worker = { workerReporting: true, instructions: "Report", tools: [read, report] };

function transport(requests: RpcMessage[]): Transport {
  let reply: (message: RpcMessage) => void;
  return {
    onMessage(receive) {
      reply = receive;
    },
    onClose() {},
    close() {},
    write(message) {
      requests.push(message);
      if (message.id === undefined) return;
      const result = message.method?.startsWith("thread/") ? { thread: { id: "thread" } } : {};
      queueMicrotask(() => reply({ id: message.id, result }));
    },
  };
}

function fixture() {
  const requests: RpcMessage[] = [];
  CodexSession.hooks = { transport: () => transport(requests) };
  return {
    session: new CodexSession({ cwd: process.cwd() }),
    bridge: () => {
      const resume = requests.filter(({ method }) => method === "thread/resume").at(-1);
      expect(resume).toBeDefined();
      const params = resume!.params as {
        config?: { mcp_servers?: Record<string, { args: string[] }> };
      };
      return Object.values(params.config?.mcp_servers ?? {})[0]?.args.at(-1);
    },
  };
}

async function rpc(path: string, method = "tools/list", threadId = "thread") {
  const socket = createConnection(path);
  try {
    const lines = createInterface(socket);
    const params = { name: "report", arguments: {}, _meta: { threadId } };
    socket.write(JSON.stringify({ id: 1, method, params }) + "\n");
    for await (const line of lines) {
      const { result } = JSON.parse(line) as {
        result: { tools?: { name: string }[]; isError?: boolean };
      };
      return result.tools?.map((t) => t.name) ?? !result.isError;
    }
    throw Error("Missing RPC reply");
  } finally {
    socket.destroy();
  }
}

afterEach(() => {
  CodexSession.hooks = null;
});

it("advertises only new declarations on the same Codex thread without weakening checks", async () => {
  const { session, bridge } = fixture();
  try {
    session.setPanelTools(own);
    await session.ready();
    session.abort();
    session.setPanelTools(worker);
    await session.ready();
    const path = bridge()!;
    expect(await rpc(path)).toEqual(["report"]);
    expect(await rpc(path, "tools/call", "child")).toBe(false);
    expect(await rpc(path, "tools/call")).toBe(true);
    session.setPanelTools(own);
    expect(await rpc(path, "tools/call")).toBe(false);
  } finally {
    session.abort();
  }
});

it("keeps changed schemas, changed descriptions and transient grants", async () => {
  const { session, bridge } = fixture();
  try {
    session.setPanelTools(own);
    await session.ready();
    for (const current of [
      { ...read, description: "New meaning" },
      { ...read, shape: { id: z.number() } },
      { ...read, transient: true, grantId: "turn" },
    ]) {
      session.abort();
      session.setPanelTools({ ...worker, tools: [current, report] });
      await session.ready();
      expect(await rpc(bridge()!)).toEqual(["read", "report"]);
    }
  } finally {
    session.abort();
  }
});

it("skips a redundant server only for a known thread and restores conservatively from disk", async () => {
  const { session, bridge } = fixture();
  session.setPanelTools(worker);
  await session.ready();
  session.abort();
  await session.ready();
  const saved = session.getState();
  session.abort();
  expect(bridge()).toBeUndefined();
  const restored = CodexSession.fromState(saved);
  try {
    restored.setPanelTools(worker);
    await restored.ready();
    expect(await rpc(bridge()!)).toEqual(["read", "report"]);
  } finally {
    restored.abort();
  }
});
