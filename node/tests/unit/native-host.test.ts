import { expect, it } from "vitest";
import { createNativeHost } from "avionics";
import type { SessionConfig } from "agent-team-wire/protocol/session";
import { AgySession as NativeAgySession } from "avionics/compat";
import { LocalHost } from "../../src/session/host";
import { AgySession } from "../../src/session/agy";
import { ClaudeSession } from "../../src/session/claude";
import { CodexSession } from "../../src/session/codex";
import { CursorSession } from "../../src/session/cursor";
import { QoderSession } from "../../src/session/qoder";

const cwd = process.cwd();

it.each([
  [undefined, ClaudeSession],
  ["claude", ClaudeSession],
  ["codex", CodexSession],
  ["agy", AgySession],
  ["cursor", CursorSession],
  ["qoder", QoderSession],
] as const)(
  "opens and restores the %s host adapter with native state intact",
  (backend, Engine) => {
    const host = new LocalHost(() => {}, "local", "Local");
    const session = host.createSession("first", { cwd, backend });
    expect(session).toBeInstanceOf(Engine);
    session.sessionId = "conversation";
    session.usage.input_tokens = 23;
    const saved = session.getState();
    host.destroySession("first");
    const resumed = host.restoreSession("second", saved);
    expect(resumed).toBeInstanceOf(Engine);
    expect(resumed.getState()).toEqual(saved);
    if (resumed instanceof AgySession) expect(resumed.toolset.tools.length).toBeGreaterThan(0);
    host.destroySession("second");
  },
);

it.each(["codex", "agy"] as const)(
  "continues to use the live %s model list after resume",
  (backend) => {
    let effort = "medium";
    const model = { backend, id: "local-model", label: "Local model" };
    const host = new LocalHost(
      () => {},
      "local",
      "Local",
      undefined,
      undefined,
      () => [{ ...model, defaultEffort: effort }],
    );
    const session = host.createSession("first", { cwd, backend, model: model.id });
    expect(session.effectiveEffort).toBe("medium");
    const saved = session.getState();
    host.destroySession("first");
    const resumed = host.restoreSession("second", saved);
    effort = "high";
    expect(resumed.effectiveEffort).toBe("high");
    host.destroySession("second");
  },
);

it("does not opt standalone native hosts into agy host tasks", () => {
  const runtime = createNativeHost();
  const session = runtime.open({ cwd, backend: "agy" });
  const resumed = runtime.resume(session.getState());
  for (const engine of [session, resumed]) {
    expect(engine).toBeInstanceOf(NativeAgySession);
    expect((engine as NativeAgySession).toolset.tools).toEqual([]);
    engine.abort();
  }
});

it("rejects an unknown driver on both entry points instead of falling back to Claude", () => {
  const host = new LocalHost(() => {}, "local", "Local");
  const config = { cwd, backend: "constructor" } as unknown as SessionConfig;
  expect(() => host.createSession("first", config)).toThrow("Unknown native driver");
  const saved = host.createSession("second", { cwd }).getState();
  host.destroySession("second");
  expect(() => host.restoreSession("third", { ...saved, config })).toThrow("Unknown native driver");
});
