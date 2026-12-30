import { AsyncLocalStorage } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  BackgroundUpdater,
  BaseTurnHandle,
  NoopUpdater,
  SlotStore,
  createAvionics,
  type Driver,
  type DriverCapabilities,
  type Session,
  type SessionSnapshot,
  type SessionSpec,
  type SchedulingOptions,
  type UsageStats,
  type AvionicsEvent,
} from "../src";
import { ManagedSession } from "../src/update/managed-session";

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
  it("opens by exact model id or custom route and keeps the resolved target across resume", async () => {
    const drivers = [makeFakeDriver("codex", []), makeFakeDriver("local", [])];
    const app = createAvionics({
      drivers,
      routes: { review: { driver: "local", model: "custom-v1" } },
    });
    try {
      const cwd = process.cwd();
      const session = app.open({ model: "review", cwd, effort: "low" });
      expect(session.driver).toBe("local");
      const saved = session.snapshot();
      expect(saved.spec).toMatchObject({ driver: "local", model: "custom-v1", effort: "low" });
      await session.close();
      expect(app.resume(saved).snapshot().spec).toEqual(saved.spec);
      expect(app.open({ driver: "codex", model: "review", cwd }).snapshot().spec.model).toBe(
        "review",
      );
      expect(() => app.open({ model: "gpt-not-in-catalog", cwd })).toThrow(/Unknown model/);
      expect(() => app.open({ model: "constructor", cwd })).toThrow(/Unknown model/);
    } finally {
      await app.dispose();
    }
  });

  it("rejects unknown route owners and resolves only registered built-in models", async () => {
    expect(() =>
      createAvionics({
        drivers: [],
        routes: { review: { driver: "missing", model: "test" } },
      }),
    ).toThrow(/Unknown avionics driver/);
    const app = createAvionics();
    const selected = createAvionics({ drivers: [] });
    try {
      for (const id of app.drivers()) {
        const [model] = await app.driver(id).models();
        const options = { model: model.id, cwd: process.cwd() };
        const session = app.open(options);
        expect(session.driver).toBe(id);
        expect(session.snapshot().spec.model).toBe(model.id);
        expect(() => selected.open(options)).toThrow(/Unknown model/);
      }
    } finally {
      await Promise.all([app.dispose(), selected.dispose()]);
    }
  });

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

function fleet(scheduling?: SchedulingOptions, cleanup = Promise.resolve()) {
  const context = new AsyncLocalStorage<string>();
  const calls: string[] = [];
  const turns = new Map<string, BaseTurnHandle>();
  const closed: string[] = [];
  const driver = (id: string): Driver => {
    const source = makeFakeDriver(id, closed);
    const track = (session: Session): Session => {
      let current: BaseTurnHandle | undefined;
      return {
        ...session,
        send(input) {
          calls.push((context.getStore() ?? "") + input.text);
          if (input.text === "fail") throw Error("start failed");
          current = new BaseTurnHandle(input.inputId ?? input.text);
          turns.set(input.text, current);
          return current;
        },
        abort() {
          current?.emit({ kind: "result", content: "", interrupted: true });
          return cleanup;
        },
        close() {
          current?.emit({ kind: "result", content: "", interrupted: true });
          return session.close();
        },
      };
    };
    return {
      ...source,
      open: (spec) => track(source.open(spec)),
      resume: (snapshot) => track(source.resume(snapshot)),
    };
  };
  const avionics = createAvionics({ drivers: [driver("a"), driver("b")], scheduling });
  return {
    avionics,
    context,
    calls,
    closed,
    turns,
    open: (driver = "a") => avionics.open({ driver, cwd: "/tmp" }),
    finish: (text: string) => turns.get(text)!.emit({ kind: "result", content: text }),
  };
}

describe("multi-agent dispatch", () => {
  it("projects queued and running work without storing it in the resume snapshot", async () => {
    const { avionics, open, finish, turns } = fleet({ concurrency: 1 });
    const session = open();
    const first = await session.dispatch({ text: "one" });
    const second = session.dispatch({ text: "two" });
    turns
      .get("one")!
      .emit({ kind: "tool_use", toolUseId: "read", toolName: "Read", content: "read" });
    expect(session.state()).toMatchObject({
      queued: 1,
      closed: false,
      pendingApprovals: [],
      turns: [first.state()],
    });
    expect(session.snapshot()).not.toHaveProperty("turns");
    finish("one");
    const next = await second;
    expect(session.state()).toMatchObject({ queued: 0, turns: [next.state()] });
    expect(first.state().tools[0].status).toBe("incomplete");
    await avionics.dispose();
    expect(session.state()).toMatchObject({ closed: true, queued: 0, turns: [] });
    await expect(session.dispatch({ text: "after" })).rejects.toThrow(/closed/);
  });

  it.each([true, false])(
    "holds the slot until a late interrupt settles (accepted: %s) and leaves the next turn alone",
    async (accepted) => {
      const driver = makeFakeDriver("slow", []);
      let complete!: (accepted: boolean) => void;
      const cleanup = new Promise<boolean>((resolve) => {
        complete = resolve;
      });
      const abort = vi.fn(() => Promise.resolve());
      const one = new BaseTurnHandle("one");
      const two = new BaseTurnHandle("two");
      const app = createAvionics({
        scheduling: { concurrency: 1 },
        drivers: [
          {
            ...driver,
            open: (spec) => ({
              ...driver.open(spec),
              interrupt: () => cleanup,
              abort,
              send: (input) => (input.text === "one" ? one : two),
            }),
          },
        ],
      });
      const session = app.open({ driver: "slow", cwd: process.cwd() });
      const peer = app.open({ driver: "slow", cwd: process.cwd() });
      const stop = new AbortController();
      await session.dispatch({ text: "one" }, { signal: stop.signal, cancellation: "interrupt" });
      const next = session.dispatch({ text: "two" });
      stop.abort();
      one.finish({ content: "one", interrupted: accepted });
      await setImmediate();
      expect(session.state()).toMatchObject({ queued: 1, turns: [] });
      expect(() => peer.send({ text: "peer" })).toThrow(/concurrency/);
      complete(accepted);
      expect(await next).toBe(two);
      expect(abort).not.toHaveBeenCalled();
      two.finish({ content: "two", interrupted: false });
      await app.dispose();
    },
  );

  it("shares slots with send, rotates ready sessions and does not block unrelated drivers", async () => {
    const { avionics, open, calls, finish } = fleet({ concurrency: 2, perDriver: { a: 1 } });
    const a = open();
    const peer = avionics.resume(a.snapshot());
    const b = open("b");
    const other = open("b");
    expect(a.id).toBe(peer.id);
    const first = a.send({ text: "first" });
    const next = avionics.dispatch(a, { text: "next" });
    const last = avionics.dispatch(a, { text: "last" });
    expect(() => peer.send({ text: "cannot skip" })).toThrow(/concurrency/);
    const second = avionics.dispatch(peer, { text: "peer" });
    const independent = await avionics.dispatch(b, { text: "independent" });
    const third = avionics.dispatch(other, { text: "other" });
    expect(calls).toEqual(["first", "independent"]);
    finish("first");
    await first.result;
    expect(calls).toEqual(["first", "independent", "other"]);
    await third;
    finish("independent");
    await independent.result;
    await second;
    finish("peer");
    await next;
    finish("next");
    await last;
    expect(calls).toEqual(["first", "independent", "other", "peer", "next", "last"]);
    await avionics.dispose();
  });

  it("preserves the waiting agent's async context and original turn stream after a failed start", async () => {
    const { avionics, open, context, finish, turns, calls } = fleet({ concurrency: 1 });
    const a = open();
    const b = open();
    const first = await context.run("A:", () => avionics.dispatch(a, { text: "one" }));
    const failure = avionics.dispatch(b, { text: "fail" });
    const next = context.run("B:", () =>
      avionics.dispatch(b, { text: "two", inputId: "correlation" }),
    );
    finish("one");
    await first.result;
    await expect(failure).rejects.toThrow("start failed");
    const turn = await next;
    expect(calls).toEqual(["A:one", "fail", "B:two"]);
    expect(turn).toBe(turns.get("two"));
    expect(turn.id).toBe("correlation");
    expect(() => b.send({ text: "race" })).toThrow(/busy/);
    const left = turn[Symbol.asyncIterator]();
    const right = turn[Symbol.asyncIterator]();
    const pending = Promise.all([left.next(), right.next()]);
    turns.get("two")!.emit({ kind: "text_delta", content: "partial" });
    for (const event of await pending) expect(event.value).toMatchObject({ content: "partial" });
    finish("two");
    expect((await turn.result).content).toBe("two");
    await avionics.dispose();
  });

  it("removes aborted requests, bounds waiting only and rejects closed or foreign sessions", async () => {
    const { avionics, open, finish, calls } = fleet({ concurrency: 1, maxQueued: 1 });
    const local = open();
    const other = fleet();
    const first = await avionics.dispatch(local, { text: "first" });
    const stop = new AbortController();
    const waiting = avionics.dispatch(local, { text: "cancel" }, { signal: stop.signal });
    await expect(avionics.dispatch(open(), { text: "full" })).rejects.toThrow(/full/);
    stop.abort(new Error("withdrawn"));
    await expect(waiting).rejects.toThrow("withdrawn");
    await expect(
      avionics.dispatch(local, { text: "again" }, { signal: stop.signal }),
    ).rejects.toThrow("withdrawn");
    const abandoned = open();
    const pending = avionics.dispatch(abandoned, { text: "closed" });
    await abandoned.close();
    await expect(pending).rejects.toThrow(/cancelled/);
    await expect(avionics.dispatch(abandoned, { text: "closed" })).rejects.toThrow(/closed/);
    await expect(avionics.dispatch(other.open(), { text: "foreign" })).rejects.toThrow(/another/);
    const accepted = avionics.dispatch(local, { text: "accepted" });
    finish("first");
    await first.result;
    await accepted;
    expect(calls).toEqual(["first", "accepted"]);
    await Promise.all([avionics.dispose(), other.avionics.dispose()]);
  });

  it("holds a slot until abort cleanup ends and removes signal listeners before reusing the session", async () => {
    let complete!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const { avionics, open, calls, finish } = fleet({ concurrency: 1 }, cleanup);
    const session = open();
    const active = new AbortController();
    const first = await avionics.dispatch(session, { text: "first" }, { signal: active.signal });
    const stopped = new AbortController();
    const second = avionics.dispatch(session, { text: "second" }, { signal: stopped.signal });
    active.abort();
    expect((await first.result).interrupted).toBe(true);
    expect(calls).toEqual(["first"]);
    complete();
    const next = await second;
    finish("second");
    await next.result;
    const third = await avionics.dispatch(session, { text: "third" });
    stopped.abort();
    finish("third");
    expect((await third.result).interrupted).toBe(false);
    await avionics.dispose();
  });

  it("cancels queued work on abort and dispose without starting another agent", async () => {
    const { avionics, open, calls, closed } = fleet({ concurrency: 1 });
    const a = open();
    const b = open();
    await avionics.dispatch(a, { text: "one" });
    const two = avionics.dispatch(a, { text: "two" });
    await a.abort();
    await expect(two).rejects.toThrow(/cancelled/);
    await avionics.dispatch(a, { text: "three" });
    const four = avionics.dispatch(b, { text: "four" });
    await avionics.dispose();
    await expect(four).rejects.toThrow(/cancelled/);
    expect(calls).toEqual(["one", "three"]);
    expect(closed).toHaveLength(2);
  });

  it("rejects invalid limits and accepts a zero-depth queue", async () => {
    expect(() => fleet({ concurrency: 0 })).toThrow(RangeError);
    expect(() => fleet({ perDriver: { a: 0.5 } })).toThrow(RangeError);
    expect(() => fleet({ maxQueued: -1 })).toThrow(RangeError);
    const { avionics, open } = fleet({ maxQueued: 0 });
    const a = open();
    await avionics.dispatch(a, { text: "one" });
    await expect(avionics.dispatch(a, { text: "two" })).rejects.toThrow(/full/);
    await avionics.dispatch(open(), { text: "other" });
    await avionics.dispose();
  });
});

it("resumes a managed session on turn completion without waiting for a polling tick", async () => {
  const updater = new BackgroundUpdater({
    store: new SlotStore("/unused"),
    policy: { enabled: false },
    harnesses: {},
  });
  const source = makeFakeDriver("a", []);
  const slot = { version: "2", directory: "v2", entrypoint: "fixture", sha256: "" };
  const current = vi.spyOn(updater, "current").mockReturnValue(undefined);
  vi.spyOn(updater, "executable").mockReturnValue("fixture");
  const turn = new BaseTurnHandle("one");
  const driver = {
    ...source,
    open: (spec: SessionSpec) => ({ ...source.open(spec), send: () => turn }),
    resume: (saved: SessionSnapshot) => ({
      ...source.resume(saved),
      ready: () => Promise.resolve(),
    }),
  };
  const session = new ManagedSession(driver, updater, { driver: "a", cwd: "/tmp" }, {});
  const first = session.send({ text: "one" });
  await setImmediate();
  current.mockReturnValue(slot);
  const swap = session.switchVersion(slot, 5000);
  await setImmediate();
  turn.emit({ kind: "result", content: "done" });
  await first.result;
  await setImmediate();
  expect(session.state().driverVersion).toBe("2");
  await swap;
  await session.close();
});
