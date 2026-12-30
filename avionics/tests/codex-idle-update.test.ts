import { afterEach, expect, it, vi } from "vitest";
import { BackgroundUpdater, SlotStore, createAvionics, createCodexDriver } from "../src";
import type { RpcMessage } from "../src/drivers/codex/app-server";
import { CodexSession } from "../src/drivers/codex/session";
import { ManagedSession } from "../src/update/managed-session";

afterEach(() => {
  CodexSession.hooks = null;
  vi.restoreAllMocks();
});

it("keeps Codex alive until work outliving its foreground turn has finished", async () => {
  const updater = new BackgroundUpdater({
    store: new SlotStore("/unused"),
    policy: { enabled: false },
    harnesses: {},
  });
  const current = vi.spyOn(updater, "current").mockReturnValue(undefined);
  vi.spyOn(updater, "executable").mockReturnValue("unused");
  const close = vi.fn();
  let receive: (message: RpcMessage) => void;
  const child = {
    type: "subAgentActivity",
    id: "activity",
    agentThreadId: "child",
    agentPath: "/child",
  };
  const notify = (method: string, params: Record<string, unknown>) =>
    receive({ method, params: { threadId: "main", ...params } });
  CodexSession.hooks = {
    transport: () => ({
      onMessage(listener) {
        receive = listener;
      },
      onClose() {},
      close,
      write({ id, method }) {
        if (id === undefined) return;
        queueMicrotask(() => {
          if (method !== "turn/start") {
            receive({ id, result: { thread: { id: "main" } } });
            return;
          }
          receive({ id, result: { turn: { id: "turn", status: "inProgress" } } });
          notify("item/started", { item: { ...child, kind: "started" } });
          notify("turn/completed", { turn: { id: "turn", status: "completed" } });
        });
      },
    }),
  };
  const spec = { driver: "codex", cwd: process.cwd() };
  const driver = createCodexDriver();
  const session = new ManagedSession(driver, updater, spec, {});
  const team = createAvionics({ drivers: [{ ...driver, open: () => session }] });
  const agent = team.open(spec);
  try {
    expect(session.canSwitch()).toBe(true);
    const turn = agent.send({ text: "delegate" });
    expect(await turn.result).toMatchObject({ interrupted: false, content: "" });
    expect(agent.state().isRunning).toBe(false);
    expect(agent.hasPendingWork).toBe(true);
    expect(session.canSwitch()).toBe(false);
    const slot = { version: "2", directory: "v2", entrypoint: "unused", sha256: "" };
    current.mockReturnValue(slot);
    expect(await session.switchVersion(slot, "idle")).toBe("deferred");
    expect(close).not.toHaveBeenCalled();
    notify("item/started", { item: { ...child, kind: "completed" } });
    expect(agent.hasPendingWork).toBe(false);
    expect(session.canSwitch()).toBe(true);

    const command = { type: "commandExecution", id: "command", status: "completed" };
    notify("item/completed", { item: { ...command, exitCode: null } });
    expect(session.canSwitch()).toBe(false);
    notify("item/completed", { item: { ...command, exitCode: 0 } });
    expect(session.canSwitch()).toBe(true);

    notify("thread/goal/updated", { goal: { status: "active" } });
    expect(session.canSwitch()).toBe(false);
    notify("thread/goal/cleared", {});
    expect(session.canSwitch()).toBe(true);

    await session.switchVersion(slot, "idle");
    expect(close).toHaveBeenCalledOnce();
    expect(agent.state().driverVersion).toBe("2");
    expect(agent.hasPendingWork).toBe(false);
  } finally {
    await team.dispose();
  }
});
