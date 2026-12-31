import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgyDriver, createAvionics, createCodexDriver } from "../src";
import { AgySession } from "../src/drivers/agy/session";
import type { RpcMessage } from "../src/drivers/codex/app-server";
import { CodexSession } from "../src/drivers/codex/session";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";

afterEach(() => {
  CodexSession.hooks = null;
});

function fakeCodex() {
  const processes: Array<Array<{ method: string; params: Record<string, unknown> }>> = [];
  CodexSession.hooks = {
    transport: () => {
      const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
      processes.push(requests);
      let receive: (message: RpcMessage) => void;
      return {
        onMessage(listener) {
          receive = listener;
        },
        onClose() {},
        close() {},
        write({ id, method, params }) {
          if (id === undefined || !method) return;
          requests.push({ method, params: (params ?? {}) as Record<string, unknown> });
          queueMicrotask(() => {
            if (method !== "turn/start") {
              receive({ id, result: { thread: { id: "main" } } });
              return;
            }
            receive({ id, result: { turn: { id: "turn", status: "inProgress" } } });
            receive({
              method: "turn/completed",
              params: { threadId: "main", turn: { id: "turn", status: "completed" } },
            });
          });
        },
      };
    },
  };
  return processes;
}

it("applies model, effort and fast mode to the live backend without a restart", async () => {
  const processes = fakeCodex();
  const setFastMode = vi.spyOn(CodexSession.prototype, "setFastMode");
  const app = createAvionics({ drivers: [createCodexDriver()] });
  try {
    const session = app.open({ driver: "codex", cwd: process.cwd(), effort: "low" });
    expect((await session.send({ text: "one" }).result).error).toBeUndefined();
    await session.configure({ effort: "high", fast: true });
    expect(setFastMode).toHaveBeenCalledExactlyOnceWith(true);
    expect((await session.send({ text: "two" }).result).error).toBeUndefined();
    await session.configure({ model: "gpt-5.5" });
    expect((await session.send({ text: "three" }).result).error).toBeUndefined();

    expect(processes).toHaveLength(1);
    const turns = processes[0].filter((request) => request.method === "turn/start");
    expect(turns).toHaveLength(3);
    expect(turns[0].params).toMatchObject({ effort: "low" });
    expect(turns[1].params).toMatchObject({ effort: "high" });
    expect(turns[2].params.model).toContain("gpt-5.5");
    expect(session.snapshot().spec).toMatchObject({ model: "gpt-5.5", effort: "high", fast: true });
  } finally {
    setFastMode.mockRestore();
    await app.dispose();
  }
});

it("restarts for a goal, and keeps a change made while a restart is under way", async () => {
  const processes = fakeCodex();
  const app = createAvionics({ drivers: [createCodexDriver()] });
  try {
    const session = app.open({ driver: "codex", cwd: process.cwd() });
    expect((await session.send({ text: "one" }).result).error).toBeUndefined();
    await session.configure({ goal: "ship it" });
    expect((await session.send({ text: "two" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(2);

    await session.configure({ systemPrompt: "Be brief." });
    const restarting = session.send({ text: "three" });
    await session.configure({ effort: "high" });
    expect((await restarting.result).error).toBeUndefined();
    expect((await session.send({ text: "four" }).result).error).toBeUndefined();
    const last = processes
      .at(-1)!
      .filter((request) => request.method === "turn/start")
      .at(-1);
    expect(last?.params).toMatchObject({ effort: "high" });
  } finally {
    await app.dispose();
  }
});

it("restarts a backend that has no setter for the changed setting", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-configure-"));
  const processes: Array<ReturnType<typeof spawnJsonRpc>> = [];
  AgySession.hooks = {
    transport: () => {
      const transport = spawnJsonRpc(process.execPath, [join(__dirname, "fixtures", "acp.mjs")], {
        cwd,
      });
      processes.push(transport);
      return transport;
    },
  };
  const app = createAvionics({ drivers: [createAgyDriver()] });
  try {
    const session = app.open({ driver: "agy", cwd });
    expect((await session.send({ text: "one" }).result).error).toBeUndefined();
    await session.configure({ effort: "high" });
    expect((await session.send({ text: "two" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(1);
    await session.configure({ fast: true });
    expect((await session.send({ text: "three" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(2);
  } finally {
    AgySession.hooks = null;
    await app.dispose();
    await Promise.all(processes.map((transport) => transport.exited));
    await rm(cwd, { recursive: true, force: true });
  }
});

it("still restarts the backend when the environment or system prompt changes", async () => {
  const processes = fakeCodex();
  const app = createAvionics({ drivers: [createCodexDriver()] });
  try {
    const session = app.open({ driver: "codex", cwd: process.cwd() });
    expect((await session.send({ text: "one" }).result).error).toBeUndefined();
    await session.configure({ systemPrompt: "Be brief." });
    expect((await session.send({ text: "two" }).result).error).toBeUndefined();
    await session.configure({ env: { CODEX_EXAMPLE: "1" } });
    expect((await session.send({ text: "three" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(3);
  } finally {
    await app.dispose();
  }
});
