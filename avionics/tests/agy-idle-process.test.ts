import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAvionics, createAgyDriver } from "../src";
import { AgySession } from "../src/drivers/agy/session";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";
import type { RpcMessage } from "../src/transport/json-rpc";

it("keeps a warm process on an equivalent patch but restarts for a changed environment", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-config-"));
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
    const env = { A: "1", B: "2" };
    const session = app.open({ driver: "agy", cwd, env });
    expect((await session.send({ text: "one" }).result).error).toBeUndefined();
    const saved = session.snapshot();
    await session.configure({ env: { B: "2", A: "1" }, goal: null });
    expect((await session.send({ text: "two" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(1);
    env.A = "3";
    expect(saved.spec.env?.A).toBe("1");
    expect(session.snapshot().spec.env?.A).toBe("1");
    await session.configure({ env });
    env.A = "4";
    expect(session.snapshot().spec.env?.A).toBe("3");
    await expect(session.configure({ policy: { shell: "deny" } })).rejects.toThrow(
      "cannot enforce",
    );
    expect((await session.send({ text: "three" }).result).error).toBeUndefined();
    expect(processes).toHaveLength(2);
  } finally {
    AgySession.hooks = null;
    await app.dispose();
    await Promise.all(processes.map((process) => process.exited));
    await rm(cwd, { recursive: true, force: true });
  }
});

it("closes the idle ACP subprocess and resumes its session in a new process", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-agy-idle-"));
  const log = join(cwd, "requests.jsonl");
  const processes: Array<ReturnType<typeof spawnJsonRpc>> = [];
  AgySession.hooks = {
    transport: () => {
      const transport = spawnJsonRpc(process.execPath, [join(__dirname, "fixtures", "acp.mjs")], {
        cwd,
        env: { ...process.env, AVIONICS_FIXTURE_LOG: log },
      });
      processes.push(transport);
      return transport;
    },
  };
  const session = new AgySession({ cwd }, undefined, false);
  try {
    await session.send("one");
    const first = processes[0];
    expect(first.pid).toBeDefined();
    expect(session.sessionId).toBe("fixture-session");
    session.setIdleReapMs(10);
    await first.exited;
    expect(() => process.kill(first.pid!, 0)).toThrow();
    session.setIdleReapMs(0);

    await session.send("two");
    expect(processes).toHaveLength(2);
    expect(session.sessionId).toBe("fixture-session");
    expect(session.usage).toMatchObject({ turns: 2, input_tokens: 8 });
    const frames = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RpcMessage);
    expect(frames.find((frame) => frame.method === "session/resume")).toMatchObject({
      params: { sessionId: "fixture-session" },
    });
    expect(frames.filter((frame) => frame.method === "session/new")).toHaveLength(1);
  } finally {
    AgySession.hooks = null;
    session.abort();
    await Promise.all(processes.map((transport) => transport.exited));
    await rm(cwd, { recursive: true, force: true });
  }
});

it.each([
  { fixture: "AVIONICS_FIXTURE_LOST", fresh: 2, loads: 0 },
  { fixture: "AVIONICS_FIXTURE_RESUME_FAILS", fresh: 1, loads: 2 },
])(
  "fails one turn when agy lost the idle conversation, then continues ($fixture)",
  async ({ fixture, fresh, loads }) => {
    const cwd = await mkdtemp(join(tmpdir(), "avionics-agy-lost-"));
    const log = join(cwd, "requests.jsonl");
    const processes: Array<ReturnType<typeof spawnJsonRpc>> = [];
    AgySession.hooks = {
      transport: () => {
        const transport = spawnJsonRpc(process.execPath, [join(__dirname, "fixtures", "acp.mjs")], {
          cwd,
          env: {
            ...process.env,
            AVIONICS_FIXTURE_LOG: log,
            ...(processes.length && { [fixture]: "1" }),
          },
        });
        processes.push(transport);
        return transport;
      },
    };
    const session = new AgySession({ cwd }, undefined, false);
    const events: Array<{ kind: string; content?: string }> = [];
    session.on("event", (event: { kind: string; content?: string }) => events.push(event));
    try {
      await session.send("one");
      session.setIdleReapMs(10);
      await processes[0].exited;
      session.setIdleReapMs(0);

      events.length = 0;
      await session.send("two");
      expect(events.at(-1)).toMatchObject({ kind: "error" });
      expect(events.at(-1)?.content).toContain("lost this conversation after its idle process");

      events.length = 0;
      await session.send("three");
      expect(events.at(-1)).toMatchObject({ kind: "result" });
      expect(events.some((event) => event.kind === "notice")).toBe(true);
      const frames = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as RpcMessage);
      expect(frames.filter((frame) => frame.method === "session/new")).toHaveLength(fresh);
      expect(frames.filter((frame) => frame.method === "session/load")).toHaveLength(loads);
    } finally {
      AgySession.hooks = null;
      session.abort();
      await Promise.all(processes.map((transport) => transport.exited));
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
