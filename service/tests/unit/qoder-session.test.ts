import { afterEach, expect, it } from "vitest";
import { QoderSession } from "../../src/node/session/qoder";
import type { StreamEvent } from "../../src/protocol/session";
import { LocalHost } from "../../src/node/session/host";

afterEach(() => {
  QoderSession.replay = null;
});

it("restores a Qoder conversation on the chosen model", () => {
  const host = new LocalHost("local", "Local");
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
