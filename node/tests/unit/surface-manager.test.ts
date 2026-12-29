import { afterEach, describe, expect, it, vi } from "vitest";
import {
  maxSurfaceLeaseMs,
  surfaceCaptureProfiles,
  type SurfaceClientMessage,
  type SurfaceLease,
  type SurfaceRegistration,
  type SurfaceRouteTier,
} from "agent-team-wire/protocol/surface";
import {
  SurfaceManager,
  type CapturedSurfaceFrame,
  type SurfaceDriver,
  type SurfaceOutput,
} from "../../src/surface/manager";
import { SurfaceRouter, type SurfaceClientAccess } from "../../../server/core/surface/router";
import { InputWindow } from "../../../frontend/webview/src/surface/inputWindow";

const target = { hostId: "device", surfaceId: "browser:default" };
const info: SurfaceRegistration = {
  id: target.surfaceId,
  hostId: target.hostId,
  kind: "browser",
  title: "Browser",
  width: 800,
  height: 600,
  available: true,
};

function image(id: number, width = 640): CapturedSurfaceFrame {
  return { width, height: 480, mime: "image/jpeg", data: Uint8Array.of(id) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(geometry?: SurfaceOutput["geometry"]) {
  vi.useFakeTimers();
  const driver = {
    snapshot: vi.fn(() => Promise.resolve("snapshot")),
    execute: vi.fn<SurfaceDriver<string, string, string>["execute"]>((action, operation) => {
      operation.check();
      operation.overlay({ action: "click", label: "Click", point: { x: 2, y: 3 } });
      return Promise.resolve(action);
    }),
    humanInput: vi.fn<SurfaceDriver["humanInput"]>(() => Promise.resolve()),
    captureFrame: vi.fn<SurfaceDriver["captureFrame"]>(() => Promise.resolve(image(42))),
    startScreencast: vi.fn<SurfaceDriver["startScreencast"]>(() => Promise.resolve()),
    onDisconnect: vi.fn<NonNullable<SurfaceDriver["onDisconnect"]>>(() => () => {}),
  } satisfies SurfaceDriver<string, string, string>;
  const output = {
    geometry,
    frame: vi.fn<SurfaceOutput["frame"]>(),
    overlay: vi.fn(),
    disconnected: vi.fn(),
  };
  const manager = new SurfaceManager(info, driver, output);
  const link = manager.connect();
  const grant = (holder: SurfaceLease["holder"] = "ai", ttlMs = 20_000, connection = link) => {
    seq = 0;
    const grantedAt = Date.now();
    const lease = {
      holder,
      leaseId: holder + "-" + grantedAt,
      grantedAt,
      expiresAt: grantedAt + ttlMs,
    };
    const command = { ...target, type: "surface_lease_grant", holder, ttlMs, lease };
    void connection.handle(command);
    return command;
  };
  const watch = async (tier: SurfaceRouteTier = "direct") => {
    void link.handle({ ...target, type: "surface_watch", tier });
    await vi.advanceTimersByTimeAsync(0);
  };
  let seq = 0;
  const humanInput = (id: string) =>
    link.handle({
      ...target,
      type: "surface_human_input",
      inputSeq: ++seq,
      leaseId: id,
      input: { type: "click", x: 1, y: 1 },
    });
  const frame = (id: number, width?: number) =>
    driver.startScreencast.mock.lastCall?.[1](image(id, width));
  return { driver, output, manager, link, grant, watch, frame, humanInput };
}

afterEach(() => {
  vi.useRealTimers();
});

it("does not issue #33 until the blocked driver finishes #1, then executes the entire burst", async () => {
  const { driver, link, grant, manager } = harness();
  const { lease } = grant("human");
  const blocked = deferred<void>();
  driver.humanInput.mockReturnValueOnce(blocked.promise);
  const sent: number[] = [];
  const done = deferred<void>();
  const failed = vi.fn();
  const window = new InputWindow(
    lease.leaseId,
    (packet) => {
      sent.push(packet.inputSeq);
      void Promise.resolve(link.handle({ ...target, ...packet })).then(() => {
        window.receipt({
          ...target,
          type: "surface_input_receipt",
          inputSeq: packet.inputSeq,
          status: "applied",
          leaseId: lease.leaseId,
        });
        if (packet.inputSeq === 80) done.resolve();
      }, failed);
      return true;
    },
    failed,
  );
  for (let i = 1; i <= 80; i++)
    expect(window.submit({ input: { type: "click", x: i, y: 1 } })).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(sent).toHaveLength(32);
  expect(driver.humanInput).toHaveBeenCalledOnce();
  blocked.resolve();
  await done.promise;
  expect(sent).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
  expect(driver.humanInput.mock.calls.map(([input]) => ("x" in input ? input.x : null))).toEqual(
    sent,
  );
  expect(failed).not.toHaveBeenCalled();
  window.close();
  manager.close();
});

it("invalidates an overflowing lease instead of waiting for the rejected sequence forever", async () => {
  const { driver, grant, humanInput, manager } = harness();
  const { lease } = grant("human");
  const blocked = deferred<void>();
  driver.humanInput.mockReturnValueOnce(blocked.promise);
  const pending = Promise.allSettled(
    Array.from({ length: 32 }, () => Promise.resolve(humanInput(lease.leaseId))),
  );
  await vi.advanceTimersByTimeAsync(0);
  await expect(humanInput(lease.leaseId)).rejects.toMatchObject({ status: "reset" });
  expect(() => humanInput(lease.leaseId)).toThrow("lease required");
  expect((await pending).every((item) => item.status === "rejected")).toBe(true);
  expect(driver.humanInput).toHaveBeenCalledOnce();
  blocked.resolve();
  manager.close();
});

it("settles stale coordinates queued before and after a geometry change and accepts the new epoch", async () => {
  const geometry = vi.fn();
  const { driver, link, grant, watch, manager } = harness(geometry);
  await watch("server");
  const { lease } = grant("human");
  const blocked = deferred<void>();
  driver.humanInput.mockReturnValueOnce(blocked.promise);
  const click = (inputSeq: number, geometryEpoch: number) =>
    link.handle({
      type: "surface_human_input",
      ...target,
      leaseId: lease.leaseId,
      inputSeq,
      geometryEpoch,
      input: { type: "click", x: inputSeq, y: 20 },
    });
  const first = click(1, 0);
  const queued = expect(click(2, 0)).rejects.toMatchObject({ status: "stale" });
  await vi.advanceTimersByTimeAsync(0);
  driver.captureFrame.mockResolvedValueOnce({
    ...image(43),
    sourceSize: { width: 600, height: 800 },
  });
  await link.handle({ type: "surface_snapshot", ...target });
  expect(geometry).toHaveBeenCalledWith({ width: 600, height: 800 }, 1);
  const stale = expect(click(3, 0)).rejects.toMatchObject({ status: "stale" });
  const fresh = click(4, 1);
  blocked.resolve();
  await Promise.all([first, queued, stale, fresh]);
  expect(driver.humanInput.mock.calls.map(([input]) => ("x" in input ? input.x : null))).toEqual([
    1, 4,
  ]);
  manager.close();
});

describe("SurfaceManager", () => {
  it("never captures while unwatched and only delivers overlays to watchers", async () => {
    const { driver, output, manager, grant } = harness();
    const { lease } = grant();
    await expect(manager.snapshotAi(lease.leaseId)).resolves.toBe("snapshot");
    await expect(manager.executeAi(lease.leaseId, "click")).resolves.toMatchObject({
      result: "click",
      overlay: { surfaceId: info.id, action: "click", point: { x: 2, y: 3 } },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(driver.startScreencast).not.toHaveBeenCalled();
    expect(driver.captureFrame).not.toHaveBeenCalled();
    expect(output.frame).not.toHaveBeenCalled();
    expect(output.overlay).not.toHaveBeenCalled();
    manager.close();
  });

  it.each([
    ["direct", 334],
    ["relay", 667],
  ] as const)(
    "limits watch frames over %s and sends zero duplicate or idle frames",
    async (tier, interval) => {
      const { driver, output, manager, link, watch, frame } = harness();
      await watch(tier);
      const [profile, deliver, signal] = driver.startScreencast.mock.lastCall!;
      expect(profile).toEqual(surfaceCaptureProfiles[tier]);
      frame(1, profile.maxWidth + 1);
      expect(output.frame).not.toHaveBeenCalled();
      frame(1);
      frame(2);
      frame(3);
      await vi.advanceTimersByTimeAsync(interval - 1);
      expect(output.frame).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(output.frame).toHaveBeenCalledTimes(2);
      expect(output.frame).toHaveBeenLastCalledWith(
        expect.objectContaining({ tier }),
        image(3).data,
      );
      frame(3);
      await vi.advanceTimersByTimeAsync(5000);
      expect(output.frame).toHaveBeenCalledTimes(2);
      void link.handle({ ...target, type: "surface_unwatch" });
      expect(signal.aborted).toBe(true);
      deliver(image(4));
      await vi.advanceTimersByTimeAsync(interval);
      expect(output.frame).toHaveBeenCalledTimes(2);
      expect(driver.captureFrame).not.toHaveBeenCalled();
      manager.close();
    },
  );

  it("captures AI bookends at the watch cap with an overlay before the action returns", async () => {
    const { driver, output, manager, grant, watch } = harness();
    const { lease } = grant();
    await watch("direct");
    const action = deferred<string>();
    driver.execute.mockImplementationOnce((_action, operation) => {
      operation.overlay({ action: "click", label: "Tap target", point: { x: 10, y: 20 } });
      return action.promise;
    });
    driver.captureFrame.mockResolvedValueOnce(image(1)).mockResolvedValueOnce(image(2));
    const done = manager.executeAi(lease.leaseId, "click");
    await vi.advanceTimersByTimeAsync(0);
    expect(output.frame).toHaveBeenCalledTimes(1);
    expect(output.overlay).toHaveBeenCalledWith(expect.objectContaining({ label: "Tap target" }));
    action.resolve("done");
    await expect(done).resolves.toMatchObject({ result: "done" });
    expect(output.frame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(334);
    expect(output.frame).toHaveBeenLastCalledWith(
      expect.objectContaining({ tier: "direct" }),
      image(2).data,
    );
    manager.close();
  });

  it.each([false, true])(
    "gives an authorized late viewer a cached first frame over the same tier (idle human: %s)",
    async (human) => {
      const { driver, output, link, frame, manager } = harness();
      const router = new SurfaceRouter();
      const device = router.connectDevice({
        hostId: info.hostId,
        notify: (message) => {
          void link.handle(message);
        },
        snapshot: () => Promise.reject(Error("Unexpected snapshot")),
        close: link.disconnect,
      });
      device.register(info);
      const received = new Map<SurfaceClientAccess, Uint8Array[]>();
      output.frame.mockImplementation((_meta, data) => {
        for (const { client, tier } of device.viewers(info.id))
          if (tier !== "server") received.get(client)?.push(data);
      });
      const viewer = (allowed: boolean) => {
        const access = {
          canWatch: () => allowed,
          canControl: () => allowed && human,
          state: () => {},
        };
        const frames: Uint8Array[] = [];
        received.set(access, frames);
        return { ...router.connectClient(access), frames };
      };
      const first = viewer(true);
      const second = viewer(true);
      const unrelated = viewer(false);
      const watch = (): SurfaceClientMessage => ({
        ...target,
        type: "surface_watch",
        tier: "direct",
        requestId: crypto.randomUUID(),
      });
      try {
        void first.handle(watch());
        await vi.advanceTimersByTimeAsync(0);
        frame(1);
        expect(first.frames).toEqual([image(1).data]);
        if (human) {
          void first.handle({
            ...target,
            type: "surface_lease_grant",
            holder: "human",
            ttlMs: 8000,
          });
          expect(driver.startScreencast.mock.lastCall?.[2].aborted).toBe(true);
        }
        expect(() => unrelated.handle(watch())).toThrow("Surface watch access denied");

        void second.handle(watch());
        await vi.advanceTimersByTimeAsync(333);
        expect(second.frames).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(second.frames).toEqual([image(1).data]);
        expect(unrelated.frames).toEqual([]);

        void second.handle(watch());
        await vi.advanceTimersByTimeAsync(3000);
        expect(second.frames).toHaveLength(1);
        expect(output.frame).toHaveBeenCalledTimes(2);
        expect(driver.startScreencast).toHaveBeenCalledOnce();
        expect(driver.captureFrame).not.toHaveBeenCalled();
      } finally {
        router.close();
        manager.close();
      }
    },
  );

  it("delivers one first frame if a human lease arrives immediately after watch", async () => {
    const { driver, output, link, grant, frame, manager } = harness();
    try {
      void link.handle({ ...target, type: "surface_watch", tier: "direct" });
      grant("human");
      await vi.advanceTimersByTimeAsync(0);
      frame(1);
      expect(output.frame).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ tier: "direct" }),
        image(1).data,
      );
      expect(driver.startScreencast.mock.lastCall?.[2].aborted).toBe(true);
      frame(2);
      await vi.advanceTimersByTimeAsync(2500);
      expect(output.frame).toHaveBeenCalledOnce();
    } finally {
      manager.close();
    }
  });

  it.each([
    ["direct", 334],
    ["relay", 667],
  ] as const)(
    "delivers the latest %s frame when a late viewer immediately takes control",
    async (tier, interval) => {
      const { driver, output, manager, link, grant, watch, frame } = harness();
      try {
        await watch(tier);
        const [, deliver, signal] = driver.startScreencast.mock.lastCall!;
        const startedAt = Date.now();
        frame(1);
        await vi.advanceTimersByTimeAsync(41);
        frame(2);
        await vi.advanceTimersByTimeAsync(15);

        void link.handle({ ...target, type: "surface_watch", tier });
        grant("human");

        await vi.advanceTimersByTimeAsync(interval - 57);
        expect(output.frame).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ tier }),
          image(1).data,
        );
        await vi.advanceTimersByTimeAsync(1);
        expect(output.frame).toHaveBeenCalledTimes(2);
        expect(output.frame).toHaveBeenLastCalledWith(
          expect.objectContaining({ tier, seq: 2, timestamp: startedAt + interval }),
          image(2).data,
        );

        expect(signal.aborted).toBe(true);
        deliver(image(3));
        await vi.advanceTimersByTimeAsync(2500);
        expect(output.frame).toHaveBeenCalledTimes(2);
        expect(driver.startScreencast).toHaveBeenCalledOnce();
        expect(driver.captureFrame).not.toHaveBeenCalled();
      } finally {
        manager.close();
      }
    },
  );

  it.each([
    { tier: "direct", interval: 334, newerScreencast: false },
    { tier: "relay", interval: 667, newerScreencast: false },
    { tier: "direct", interval: 334, newerScreencast: true },
    { tier: "relay", interval: 667, newerScreencast: true },
  ] as const)(
    "delivers the latest $tier frame when a late viewer takes over from AI (newer screencast $newerScreencast)",
    async ({ tier, interval, newerScreencast }) => {
      const { driver, output, manager, link, grant, watch, frame } = harness();
      const afterAction = deferred<CapturedSurfaceFrame>();
      driver.captureFrame.mockResolvedValueOnce(image(1)).mockReturnValueOnce(afterAction.promise);
      try {
        await watch(tier);
        const [, deliver, signal] = driver.startScreencast.mock.lastCall!;
        const startedAt = Date.now();
        frame(1);
        await vi.advanceTimersByTimeAsync(25);
        const { lease } = grant();
        await expect(manager.executeAi(lease.leaseId, "click")).resolves.toMatchObject({
          result: "click",
        });
        expect(driver.captureFrame).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(142);
        afterAction.resolve(image(2));
        await vi.advanceTimersByTimeAsync(15);
        if (newerScreencast) frame(3);

        void link.handle({ ...target, type: "surface_watch", tier });
        void link.handle({
          ...target,
          type: "surface_lease_revoke",
          leaseId: lease.leaseId,
          reason: "human_takeover",
        });
        grant("human");

        await vi.advanceTimersByTimeAsync(interval - 183);
        expect(output.frame).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ tier }),
          image(1).data,
        );
        await vi.advanceTimersByTimeAsync(1);
        expect(output.frame).toHaveBeenCalledTimes(2);
        expect(output.frame).toHaveBeenLastCalledWith(
          expect.objectContaining({ tier, seq: 3, timestamp: startedAt + interval }),
          image(newerScreencast ? 3 : 2).data,
        );

        expect(signal.aborted).toBe(true);
        deliver(image(4));
        await vi.advanceTimersByTimeAsync(2500);
        expect(output.frame).toHaveBeenCalledTimes(2);
        expect(driver.startScreencast).toHaveBeenCalledOnce();
      } finally {
        manager.close();
      }
    },
  );

  it.each(["route change", "unwatch", "disconnect"] as const)(
    "discards a pending idle takeover frame on %s",
    async (reason) => {
      const { driver, output, manager, link, grant, watch, frame } = harness();
      try {
        await watch();
        frame(1);
        frame(2);
        grant("human");
        expect(driver.startScreencast.mock.lastCall?.[2].aborted).toBe(true);

        if (reason === "route change") {
          await watch("relay");
        } else if (reason === "unwatch") {
          void link.handle({ ...target, type: "surface_unwatch" });
          await watch();
        } else {
          link.disconnect();
          void manager.connect().handle({ ...target, type: "surface_watch", tier: "direct" });
        }

        await vi.advanceTimersByTimeAsync(1000);
        expect(driver.startScreencast).toHaveBeenCalledTimes(2);
        expect(output.frame).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ tier: "direct" }),
          image(1).data,
        );
      } finally {
        manager.close();
      }
    },
  );

  it.each([
    ["direct", 84],
    ["relay", 200],
  ] as const)(
    "raises the %s cap during valid human input and stops after two seconds",
    async (tier, interval) => {
      const { driver, output, manager, grant, watch, frame, humanInput } = harness();
      const { lease } = grant("human");
      await watch(tier);
      const [, , initial] = driver.startScreencast.mock.lastCall!;
      frame(0);
      expect(output.frame).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ tier }),
        image(0).data,
      );
      expect(initial.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(667);
      output.frame.mockClear();
      await humanInput(lease.leaseId);
      const [, , signal] = driver.startScreencast.mock.lastCall!;
      frame(1);
      frame(2);
      await vi.advanceTimersByTimeAsync(interval - 1);
      expect(output.frame).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(output.frame).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1999 - interval);
      expect(signal.aborted).toBe(false);
      frame(3);
      frame(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      expect(output.frame).toHaveBeenCalledTimes(3);
      await humanInput(lease.leaseId);
      expect(driver.startScreencast).toHaveBeenCalledTimes(3);
      manager.close();
    },
  );

  it("uses server capture only for explicit snapshots while watched", async () => {
    const { driver, output, manager, link, grant, watch, humanInput } = harness();
    const request = { ...target, type: "surface_snapshot" };
    await expect(link.handle(request)).rejects.toThrow("requires a watch");
    const { lease } = grant("human");
    await watch("server");
    await humanInput(lease.leaseId);
    await vi.advanceTimersByTimeAsync(2000);
    expect(driver.startScreencast).not.toHaveBeenCalled();
    expect(driver.captureFrame).not.toHaveBeenCalled();
    expect(await link.handle(request)).toMatchObject({
      type: "surface_frame",
      hostId: target.hostId,
      data: "Kg==",
      meta: { tier: "server", bytes: 1 },
    });
    expect(driver.captureFrame).toHaveBeenCalledWith(
      surfaceCaptureProfiles.server,
      expect.any(AbortSignal),
    );
    expect(output.frame).not.toHaveBeenCalled();
    manager.close();
  });

  it("invalidates the previous cast and in-flight screenshot when viewing ends", async () => {
    const { driver, output, manager, link, watch } = harness();
    await watch();
    const reply = deferred<CapturedSurfaceFrame>();
    driver.captureFrame.mockReturnValueOnce(reply.promise);
    const pending = expect(link.handle({ ...target, type: "surface_snapshot" })).rejects.toThrow(
      "watch changed",
    );
    await vi.advanceTimersByTimeAsync(0);
    const [, deliver, signal] = driver.startScreencast.mock.lastCall!;
    void link.handle({ ...target, type: "surface_unwatch" });
    await pending;
    expect(signal.aborted).toBe(true);
    reply.resolve(image(2));
    deliver(image(3));
    expect(output.frame).not.toHaveBeenCalled();
    manager.close();
  });

  it("finishes an authorized snapshot when the aggregate streaming route changes", async () => {
    const { driver, manager, link, watch } = harness();
    await watch("server");
    const reply = deferred<CapturedSurfaceFrame>();
    driver.captureFrame.mockReturnValueOnce(reply.promise);
    const pending = link.handle({ ...target, type: "surface_snapshot" });
    await watch("direct");
    reply.resolve(image(9));
    await expect(pending).resolves.toMatchObject({ meta: { tier: "server" } });
    manager.close();
  });

  it("bounds how long the AI step waits for preview capture and returns its result before the post-frame", async () => {
    const { driver, manager, grant, watch } = harness();
    const { lease } = grant("ai", 200);
    await watch();
    const reply = deferred<CapturedSurfaceFrame>();
    driver.captureFrame.mockReturnValue(reply.promise);
    const done = manager.executeAi(lease.leaseId, "click");
    await vi.advanceTimersByTimeAsync(50);
    await expect(done).resolves.toMatchObject({ result: "click" });
    expect(driver.execute).toHaveBeenCalledOnce();
    expect(driver.captureFrame).toHaveBeenCalledTimes(2);
    manager.close();
    reply.resolve(image(4));
  });

  it.each(["takeover", "revoke", "disconnect", "expiry"] as const)(
    "immediately drops a pending AI action on %s",
    async (cause) => {
      const { driver, output, manager, link, grant } = harness();
      const command = grant("ai", 100);
      const { lease } = command;
      const reply = deferred<string>();
      driver.execute.mockReturnValueOnce(reply.promise);
      const result = manager.executeAi(lease.leaseId, "click");
      const failed = expect(result).rejects.toThrow("lease ended");
      await vi.advanceTimersByTimeAsync(0);
      const [, action] = driver.execute.mock.lastCall!;
      const revoke = {
        ...target,
        type: "surface_lease_revoke",
        leaseId: lease.leaseId,
        reason: "stop",
      };
      if (cause === "takeover") grant("human");
      if (cause === "revoke") void link.handle(revoke);
      if (cause === "disconnect") link.disconnect();
      if (cause === "expiry") await vi.advanceTimersByTimeAsync(100);
      await failed;
      expect(action.signal.aborted).toBe(true);
      expect(() => action.overlay({ action: "click", label: "Late" })).toThrow("lease ended");
      reply.resolve("late");
      expect(output.overlay).not.toHaveBeenCalled();
      await expect(manager.executeAi(lease.leaseId, "click")).rejects.toThrow("lease required");
      const next = manager.connect();
      expect(() => link.handle(command)).toThrow("connection ended");
      expect(() => next.handle(command)).toThrow(cause === "expiry" ? "expired" : "already used");
      manager.close();
    },
  );

  it("checks expiry again at the local operation even if the timer has not run", async () => {
    const { manager, driver, grant } = harness();
    const { lease } = grant("ai", 100);
    vi.setSystemTime(lease.expiresAt);
    await expect(manager.executeAi(lease.leaseId, "click")).rejects.toThrow("lease required");
    expect(driver.execute).not.toHaveBeenCalled();
    manager.close();
  });

  it("bounds a maximum-duration lease by elapsed time despite clock skew and rollback", async () => {
    const { manager, link } = harness();
    const grantedAt = Date.now() + 10;
    const lease = {
      leaseId: "skewed",
      holder: "ai",
      grantedAt,
      expiresAt: grantedAt + maxSurfaceLeaseMs,
    };
    void link.handle({
      ...target,
      type: "surface_lease_grant",
      holder: "ai",
      ttlMs: maxSurfaceLeaseMs,
      lease,
    });
    await expect(manager.snapshotAi(lease.leaseId)).resolves.toBe("snapshot");
    vi.setSystemTime(grantedAt - 1200);
    await vi.advanceTimersByTimeAsync(maxSurfaceLeaseMs);
    await expect(manager.snapshotAi(lease.leaseId)).rejects.toThrow("lease required");
    manager.close();
  });

  it("keeps streaming through queued human work and stops two seconds after the input ends", async () => {
    const { driver, manager, grant, watch, frame, humanInput } = harness();
    const { lease } = grant("human");
    await watch();
    const reply = deferred<void>();
    driver.humanInput.mockReturnValueOnce(reply.promise);
    const first = humanInput(lease.leaseId);
    const second = humanInput(lease.leaseId);
    await vi.advanceTimersByTimeAsync(0);
    frame(1);
    await vi.advanceTimersByTimeAsync(2000);
    const signal = driver.startScreencast.mock.lastCall?.[2];
    expect(signal?.aborted).toBe(false);
    reply.resolve();
    await Promise.all([first, second]);
    expect(driver.humanInput).toHaveBeenCalledTimes(2);
    expect(driver.startScreencast).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    manager.close();
  });

  it("rejects a human grant if the local link has already received its revocation", () => {
    const { manager, link } = harness();
    const grantedAt = Date.now();
    const lease = { holder: "human", leaseId: "revoked", grantedAt, expiresAt: grantedAt + 200 };
    void link.handle({
      ...target,
      type: "surface_lease_revoke",
      leaseId: lease.leaseId,
      reason: "viewer_unwatched",
    });
    expect(() =>
      link.handle({ ...target, type: "surface_lease_grant", holder: "human", ttlMs: 200, lease }),
    ).toThrow("lease already used");
    manager.close();
  });

  it("does not prune old lease IDs on a wall-clock jump", () => {
    const { manager, link, grant } = harness();
    const old = grant("ai", 1000);
    link.disconnect();
    const next = manager.connect();
    vi.setSystemTime(old.lease.expiresAt + 10);
    grant("ai", 1000, next);
    vi.setSystemTime(old.lease.grantedAt);
    expect(() => next.handle(old)).toThrow("lease already used");
    manager.close();
  });

  it("drops queued human input as soon as the owning lease ends", async () => {
    const { driver, manager, link, grant, humanInput } = harness();
    const { lease } = grant("human");
    const reply = deferred<void>();
    driver.humanInput.mockReturnValueOnce(reply.promise);
    const first = expect(humanInput(lease.leaseId)).rejects.toThrow("lease ended");
    const second = expect(humanInput(lease.leaseId)).rejects.toThrow("lease ended");
    await vi.advanceTimersByTimeAsync(0);
    const [, operation] = driver.humanInput.mock.lastCall!;
    void link.handle({
      ...target,
      type: "surface_lease_revoke",
      leaseId: lease.leaseId,
      reason: "stop",
    });
    await Promise.all([first, second]);
    expect(operation.signal.aborted).toBe(true);
    expect(driver.humanInput).toHaveBeenCalledTimes(1);
    reply.resolve();
    manager.close();
  });

  it.each(["human", "ai"] as const)(
    "waits for revoked human input to reset before the next %s command",
    async (holder) => {
      const { driver, manager, link, grant, humanInput } = harness();
      const { lease } = grant("human");
      const reset = deferred<void>();
      driver.humanInput.mockReturnValueOnce(reset.promise);
      const old = expect(humanInput(lease.leaseId)).rejects.toThrow("lease ended");
      await vi.advanceTimersByTimeAsync(1);
      void link.handle({
        ...target,
        type: "surface_lease_revoke",
        leaseId: lease.leaseId,
        reason: "stop",
      });
      await old;
      const next = grant(holder).lease;
      const command =
        holder === "human" ? humanInput(next.leaseId) : manager.executeAi(next.leaseId, "click");
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(driver.humanInput).toHaveBeenCalledOnce();
        expect(driver.execute).not.toHaveBeenCalled();
      } finally {
        reset.resolve();
        await command;
        manager.close();
      }
      if (holder === "human") expect(driver.humanInput).toHaveBeenCalledTimes(2);
      else expect(driver.execute).toHaveBeenCalledOnce();
    },
  );

  it("cancels the local lease and stream when the driver disappears", async () => {
    const { driver, output, manager, link, grant, watch } = harness();
    const { lease } = grant("ai");
    await watch();
    const [, , signal] = driver.startScreencast.mock.lastCall!;
    driver.onDisconnect.mock.lastCall![0]();
    expect(signal.aborted).toBe(true);
    expect(output.disconnected).toHaveBeenCalledTimes(1);
    expect(() => link.handle({ ...target, type: "surface_watch", tier: "relay" })).toThrow(
      "connection ended",
    );
    await expect(manager.executeAi(lease.leaseId, "click")).rejects.toThrow("lease required");
  });
});

it("orders a 40ms clipboard paste before a 3ms direct Enter and discards gaps on revoke", async () => {
  const { link, grant, driver } = harness();
  const { lease } = grant("human");
  const send = (inputSeq: number, input: object) =>
    link.handle({
      ...target,
      type: "surface_human_input",
      leaseId: lease.leaseId,
      inputSeq,
      input,
    });
  const paste = { type: "text", text: "pasted" };
  const enter = { type: "key", key: "Enter" };
  setTimeout(() => void send(1, paste), 40);
  setTimeout(() => void send(2, enter), 3);
  await vi.advanceTimersByTimeAsync(39);
  expect(driver.humanInput).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(driver.humanInput.mock.calls.map(([input]) => input)).toEqual([paste, enter]);
  await expect(send(2, enter)).rejects.toThrow("Duplicate");
  const pending = expect(send(4, enter)).rejects.toThrow("lease ended");
  await link.handle({
    ...target,
    type: "surface_lease_revoke",
    leaseId: lease.leaseId,
    reason: "hand-back",
  });
  await pending;
  expect(() => send(3, paste)).toThrow("lease required");
  expect(driver.humanInput).toHaveBeenCalledTimes(2);
});
