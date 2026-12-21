import { describe, expect, it } from "vitest";
import {
  BaseTurnHandle,
  NoopUpdater,
  createAvionics,
  type Driver,
  type DriverCapabilities,
  type Session,
  type SessionSnapshot,
  type SessionSpec,
  type UsageStats,
  type AvionicsEvent,
} from "../src";

const EMPTY_USAGE: UsageStats = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
  durationMs: 0,
};

function makeFakeDriver(id: string, closedIds: string[]): Driver {
  const capabilities: DriverCapabilities = {
    steer: "native",
    effort: ["low", "medium", "high"],
    fastMode: true,
    attachments: ["image", "file"],
    mcp: ["in_process", "http"],
    backgroundTasks: true,
    scheduledWake: false,
    autoUpdate: false,
  };

  const makeSession = (
    spec: SessionSpec,
    sessionId: string | null,
    opaque?: Readonly<Record<string, unknown>>,
  ): Session => {
    const listeners = new Set<(ev: AvionicsEvent) => void>();
    return {
      id: sessionId ?? `sess-${id}`,
      driver: id,
      capabilities,
      send(input) {
        const turn = new BaseTurnHandle("t-1");
        queueMicrotask(() => {
          const ev1: AvionicsEvent = { kind: "text_delta", content: `echo:${input.text}` };
          const ev2: AvionicsEvent = { kind: "result", content: `echo:${input.text}` };
          for (const l of listeners) {
            l(ev1);
            l(ev2);
          }
          turn.emit(ev1);
          turn.emit(ev2);
        });
        return turn;
      },
      steer: () => Promise.resolve(true),
      interrupt: () => Promise.resolve(true),
      abort: () => Promise.resolve(),
      close: () => {
        closedIds.push(sessionId ?? `sess-${id}`);
        return Promise.resolve();
      },
      configure: () => Promise.resolve({ applied: "immediate" }),
      setMcpServers: () => Promise.resolve(),
      stopTask: () => Promise.resolve(),
      cancelWake: () => Promise.resolve(null),
      state: () => ({
        runState: "idle",
        isRunning: false,
        canSteer: false,
        interruptPending: false,
        effectiveEffort: spec.effort ?? null,
        context: null,
        usage: EMPTY_USAGE,
        backgroundTasks: [],
        wake: null,
      }),
      snapshot: () => ({
        driver: id,
        sessionId,
        spec: {
          driver: spec.driver,
          cwd: spec.cwd,
          model: spec.model,
          effort: spec.effort,
        },
        usage: EMPTY_USAGE,
        opaque,
      }),
      on(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  };

  return {
    id,
    capabilities,
    probe: () => Promise.resolve({ id, available: true, version: "1.0.0", capabilities }),
    models: () => Promise.resolve([]),
    quota: () => Promise.resolve([]),
    commands: () => Promise.resolve([]),
    open: (spec) => makeSession(spec, "s-new", { cursor: 1 }),
    resume: (snapshot: SessionSnapshot) =>
      makeSession(snapshot.spec, snapshot.sessionId, snapshot.opaque),
  };
}

describe("avionics facade", () => {
  it("registers drivers, rejects duplicates, probes, and streams turns via both AsyncIterable and result", async () => {
    const closed: string[] = [];
    const avionics = createAvionics({ drivers: [makeFakeDriver("codex", closed)] });

    expect(avionics.drivers()).toEqual(["codex"]);
    expect(() =>
      createAvionics({ drivers: [makeFakeDriver("codex", []), makeFakeDriver("codex", [])] }),
    ).toThrow(/Duplicate avionics driver/);

    const probes = await avionics.probe();
    expect(probes).toHaveLength(1);
    expect(probes[0]?.available).toBe(true);

    const session = avionics.open({ driver: "codex", cwd: "/tmp", effort: "medium" });
    const seen: AvionicsEvent[] = [];
    const turn = session.send({ text: "hello" });
    for await (const ev of turn) {
      seen.push(ev);
    }
    const result = await turn.result;
    expect(seen.map((e) => e.kind)).toEqual(["text_delta", "result"]);
    expect(result.content).toBe("echo:hello");
    expect(result.interrupted).toBe(false);

    const snap = session.snapshot();
    expect(snap.opaque).toEqual({ cursor: 1 });
    const resumed = avionics.resume(snap);
    expect(resumed.snapshot().opaque).toEqual({ cursor: 1 });

    await avionics.dispose();
    expect(closed).toEqual(["s-new", "s-new"]);
  });

  it("handles error terminal events and NoopUpdater cleanly", async () => {
    const turn = new BaseTurnHandle("t-err");
    turn.emit({ kind: "text_delta", content: "partial" });
    turn.emit({ kind: "error", content: "boom" });
    const events: AvionicsEvent[] = [];
    for await (const ev of turn) events.push(ev);
    const res = await turn.result;
    expect(events.map((e) => e.kind)).toEqual(["text_delta", "error"]);
    expect(res.content).toBe("partial");
    expect(res.error).toBe("boom");

    const updater = new NoopUpdater(["codex"]);
    expect(await updater.check("codex")).toEqual([]);
    const applied = await updater.apply("codex");
    expect(applied.applied).toBe(false);
  });
});
