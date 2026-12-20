import { restrictDirectory } from "../../../server/local/platform/private-files";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { SDKMessage } from "@qodercn-ai/qodercn-agent-sdk";
import { afterEach, expect, it } from "vitest";
import { QoderSession } from "../../src/session/qoder";
import type { StreamEvent } from "agent-team-wire/protocol/session";
import { LocalHost } from "../../src/session/host";

afterEach(() => {
  QoderSession.replay = null;
});

it("restores a Qoder conversation on the chosen model", () => {
  const host = new LocalHost(restrictDirectory, "local", "Local");
  const session = host.createSession("agent", {
    backend: "qoder",
    model: "qoder/auto",
    cwd: process.cwd(),
  });
  expect(session).toBeInstanceOf(QoderSession);
  session.sessionId = "conversation";
  session.setModel?.("qoder/fast", undefined, false);
  const restored = host.restoreSession("agent", session.getState());
  expect(restored).toBeInstanceOf(QoderSession);
  expect(restored.sessionId).toBe("conversation");
  expect(restored.getState().config.model).toBe("qoder/fast");
});

it("closes interrupted panel calls before the terminal result", async () => {
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  const events: StreamEvent[] = [];
  QoderSession.replay = () => ({
    async *[Symbol.asyncIterator]() {
      const tape = await readFile(join(__dirname, "../snap/qoder/panel.jsonl"), "utf8");
      for (const line of tape.trim().split("\n")) {
        const { frame } = JSON.parse(line) as { frame?: SDKMessage };
        if (frame) yield frame;
      }
    },
  });
  session.on("event", (e: StreamEvent) => {
    events.push(e);
    if (e.toolName === "mcp__panel__ping") session.abort();
  });
  await session.send("ping");
  const ping = events.find((e) => e.toolName === "mcp__panel__ping")!;
  expect(ping).toBeDefined();
  expect(events.at(-1)).toMatchObject({ kind: "result", interrupted: true });
  const results = events.filter((e) => e.kind === "tool_result" && e.toolUseId === ping.toolUseId);
  expect(results).toHaveLength(1);
  expect(results[0].isError).toBe(true);
  expect(results[0].durationMs).toBeTypeOf("number");
});
it("settles a stopped turn once and accepts the next send", async () => {
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  const events: StreamEvent[] = [];
  session.on("event", (e: StreamEvent) => events.push(e));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  QoderSession.replay = () => ({
    [Symbol.asyncIterator]() {
      return {
        async next() {
          await gate;
          return { done: true as const, value: undefined };
        },
      };
    },
  });
  const running = session.send("first");
  await expect(session.send("second")).rejects.toThrow("busy");
  expect(await session.interrupt()).toBe(true);
  release();
  await running;
  expect(events).toEqual([{ kind: "result", content: "", interrupted: true }]);
  expect(session.isRunning).toBe(false);
  await session.send("next");
  expect(events[1].kind).toBe("error");
});
