import { buildSync } from "esbuild";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  maxSurfaceLeaseMs,
  sanitizeSurfaceHumanInput,
  type SurfaceLease,
  type SurfaceNodeNotification,
  type SurfaceRegistration,
  type SurfaceSnapshotReply,
} from "yoke-wire/protocol/surface";
import {
  SurfaceRouter,
  type SurfaceClientAccess,
  type SurfaceDeviceAccess,
} from "../core/surface/router";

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

const snapshot: SurfaceSnapshotReply = {
  type: "surface_frame",
  hostId: info.hostId,
  data: "AQ==",
  meta: {
    surfaceId: info.id,
    seq: 1,
    timestamp: 1,
    mime: "image/jpeg",
    width: 1,
    height: 1,
    tier: "server",
    bytes: 1,
  },
};

function harness() {
  const router = new SurfaceRouter();
  const notify = vi.fn<(message: SurfaceNodeNotification) => void>();
  const pull = vi.fn<SurfaceDeviceAccess["snapshot"]>().mockResolvedValue(snapshot);
  const close = vi.fn();
  const attach = () => router.connectDevice({ hostId: info.hostId, notify, snapshot: pull, close });
  const device = attach();
  device.register(info);
  const client = (watch = false, control?: SurfaceLease["holder"]) => {
    const access = {
      canWatch: vi.fn(() => watch),
      canControl: vi.fn<SurfaceClientAccess["canControl"]>(
        (_surface, holder) => holder === control,
      ),
      state: vi.fn<SurfaceClientAccess["state"]>(),
      receipt: vi.fn<NonNullable<SurfaceClientAccess["receipt"]>>(),
    } satisfies SurfaceClientAccess;
    return { ...router.connectClient(access), access };
  };
  return { router, notify, pull, close, attach, device, client };
}

type Client = ReturnType<ReturnType<typeof harness>["client"]>;

function watchRequest(tier: string, surfaceId = target.surfaceId) {
  return { ...target, surfaceId, type: "surface_watch", requestId: crypto.randomUUID(), tier };
}

function request(holder: SurfaceLease["holder"], ttlMs = 1000) {
  return { ...target, type: "surface_lease_grant", holder, ttlMs, workspaceId: "workspace" };
}

function grant(client: Client, holder: SurfaceLease["holder"], ttlMs?: number) {
  const lease = client.handle(request(holder, ttlMs));
  if (!lease || !("leaseId" in lease)) throw Error("Expected a lease");
  return lease;
}

function input(lease: SurfaceLease) {
  return {
    ...target,
    type: "surface_human_input",
    inputSeq: 1,
    leaseId: lease.leaseId,
    input: { type: "click", x: 10, y: 20 },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("a phone can end only its own current grant without dropping viewers or the connection", () => {
  const { router, device, client, close, attach } = harness();
  const viewer = client(true, "ai");
  void viewer.handle(watchRequest("server"));
  const first = grant(viewer, "ai");
  device.endLease(info.id, first.leaseId);
  expect(() => viewer.authorizeAi(target, first.leaseId)).toThrow();
  const next = grant(viewer, "ai");
  device.endLease(info.id, first.leaseId);
  expect(viewer.authorizeAi(target, next.leaseId)).toEqual(next);
  expect(device.viewers(info.id)).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();
  attach();
  expect(() => device.endLease(info.id, next.leaseId)).toThrow();
  router.close();
});

describe("SurfaceRouter", () => {
  it("delivers idle browser metadata only to opting-in clients and removes legacy rows", () => {
    const router = new SurfaceRouter();
    const legacy = new Set<string>();
    const client = router.connectClient({
      canWatch: () => true,
      canControl: () => false,
      state: (message) => {
        legacy.add(message.surface.id);
      },
      list: (message) => {
        expect(message.hostId).toBe(info.hostId);
        legacy.clear();
        for (const surface of message.surfaces) legacy.add(surface.id);
      },
    });
    const state = vi.fn<SurfaceClientAccess["state"]>();
    const studio = router.connectClient({ canWatch: () => true, canControl: () => false, state });
    const device = router.connectDevice({
      hostId: info.hostId,
      notify: vi.fn(),
      snapshot: () => Promise.resolve(snapshot),
      close: vi.fn(),
    });
    expect(studio.handle({ type: "surface_list", includeStandby: true })).toMatchObject({
      surfaces: [],
    });
    const standby = { ...info, standby: true as const };
    device.register(standby, 0);
    expect(legacy.size).toBe(0);
    expect(state.mock.calls.at(-1)?.[0].surface).toMatchObject({ standby: true, available: false });
    expect(client.handle({ type: "surface_list" })).toMatchObject({ surfaces: [] });
    const canNotWatch = router.connectClient({
      canWatch: () => false,
      canControl: () => false,
      state: vi.fn(),
    });
    expect(canNotWatch.handle({ type: "surface_list", includeStandby: true })).toMatchObject({
      surfaces: [],
    });
    device.register(info, 0);
    expect(Array.from(legacy)).toEqual([info.id]);
    device.register(standby, 0);
    expect(legacy.size).toBe(0);
    device.disconnect();
    expect(legacy.size).toBe(0);
    expect(state.mock.calls.at(-1)?.[0].surface).toMatchObject({
      available: false,
      standby: undefined,
    });
    router.close();
  });

  it("sends stale coordinates as sequence tombstones and routes receipts only to the lease owner", () => {
    const { client, device, notify, router } = harness();
    device.register(info, 1);
    const owner = client(true, "human");
    const other = client(true, "human");
    const watch = watchRequest("server");
    void owner.handle(watch);
    void other.handle(watch);
    const lease = grant(owner, "human");
    const stale = { ...input(lease), geometryEpoch: 0, input: { type: "click", x: 999, y: 1 } };
    void owner.handle(stale);
    expect(notify).toHaveBeenLastCalledWith({ ...stale, staleGeometry: true });
    const receipt = {
      ...target,
      type: "surface_input_receipt",
      leaseId: lease.leaseId,
      inputSeq: 1,
      status: "stale",
    };
    device.receive({ ...receipt, leaseId: "unrelated" });
    expect(owner.access.receipt).not.toHaveBeenCalled();
    device.receive(receipt);
    expect(owner.access.receipt).toHaveBeenCalledWith(receipt);
    expect(other.access.receipt).not.toHaveBeenCalled();
    const next = { ...input(lease), inputSeq: 2, geometryEpoch: 1 };
    void owner.handle(next);
    expect(notify).toHaveBeenLastCalledWith(next);
    device.receive({ ...receipt, inputSeq: 35, status: "reset" });
    expect(() => owner.handle(next)).toThrow("control lease required");
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "surface_lease_revoke", leaseId: lease.leaseId }),
    );
    router.close();
  });
  it("shares the first authorized phone capture across viewers and fences stale projection replies", async () => {
    const { client, device, router, pull } = harness();
    const id = "android:screen";
    const project = (projection: string) =>
      device.receive({
        type: "surface_register",
        surface: { ...info, id, kind: "android", projection },
      });
    const watch = watchRequest("server", id);
    const request = { ...target, surfaceId: id, type: "surface_snapshot" };
    const first = client(true);
    const second = client(true);
    pull.mockResolvedValue({ ...snapshot, meta: { ...snapshot.meta, surfaceId: id } });
    project("idle");
    void first.handle(watch);
    project("requesting");
    void second.handle(watch);
    expect(pull).not.toHaveBeenCalled();
    project("active");
    const a = first.handle({ ...request, requestId: "a" });
    const b = second.handle({ ...request, requestId: "b" });
    expect(pull).toHaveBeenCalledTimes(1);
    await expect(a).resolves.toMatchObject({ type: "surface_frame", requestId: "a" });
    await expect(b).resolves.toMatchObject({ type: "surface_frame", requestId: "b" });
    const old = second.handle(request);
    project("idle");
    project("active");
    await expect(old).rejects.toThrow("projection ended");
    expect(pull).toHaveBeenCalledTimes(2);
    router.close();
  });

  it("retries a dismissed phone prompt on explicit rewatch even with other viewers", () => {
    const { client, device, router, notify } = harness();
    const screen = { ...info, id: "android:screen", kind: "android" };
    const watch = watchRequest("server", screen.id);
    const first = client(true);
    const second = client(true);
    const project = (projection: string) =>
      device.receive({ type: "surface_register", surface: { ...screen, projection } });
    project("idle");
    const controller = client(true, "ai");
    expect(() =>
      controller.handle({ ...request("ai"), surfaceId: screen.id, workspaceId: undefined }),
    ).toThrow("requires a workspace");
    void first.handle(watch);
    project("requesting");
    void second.handle(watch);
    project("idle");
    expect(notify).toHaveBeenCalledTimes(1);
    void second.handle(watch);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({
      ...target,
      surfaceId: screen.id,
      type: "surface_watch",
      tier: "server",
    });
    project("active");
    void second.handle(watch);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(device.viewers(screen.id)).toHaveLength(2);
    router.close();
  });

  it("publishes on-demand Android projection changes without granting control or starting a watch", () => {
    const { client, device, router, notify } = harness();
    const viewer = client(true);
    const stranger = client();
    const screen = { ...info, id: "android:screen", kind: "android" };
    for (const projection of ["idle", "requesting", "active", "idle"]) {
      const approval =
        projection === "requesting"
          ? { approval: { kind: "projection", status: "notifications_blocked" } }
          : {};
      device.receive({ type: "surface_register", surface: { ...screen, projection, ...approval } });
      const surface = { ...screen, projection, ...approval, controlMode: "idle" };
      expect(viewer.access.state).toHaveBeenLastCalledWith({ type: "surface_state", surface });
      expect(viewer.handle({ type: "surface_list" })).toMatchObject({
        surfaces: [expect.anything(), surface],
      });
    }
    expect(stranger.access.state).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    router.close();
  });

  it("acknowledges an idle revoke only to the authorized requesting connection", () => {
    const { client, notify, router } = harness();
    const requester = client(true);
    const spectator = client(true);
    const outsider = client();
    const revoke = {
      ...target,
      type: "surface_lease_revoke",
      leaseId: "previous_lease",
      reason: "emergency_stop",
    };

    void outsider.handle(revoke);
    void requester.handle(revoke);

    expect(requester.access.state).toHaveBeenCalledExactlyOnceWith({
      type: "surface_state",
      surface: { ...info, controlMode: "idle" },
    });
    expect(spectator.access.state).not.toHaveBeenCalled();
    expect(outsider.access.state).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    router.close();
  });

  it("authorizes viewing and control separately and keeps the lease with its owner", () => {
    vi.useFakeTimers();
    const { client, router } = harness();
    const viewer = client(true);
    const other = client(true, "ai");
    const executor = client(false, "ai");
    expect(viewer.handle({ type: "surface_list" })).toMatchObject({
      surfaces: [{ ...info, controlMode: "idle" }],
    });
    expect(
      viewer.handle({ type: "surface_list", hostId: "unavailable", requestId: "scoped" }),
    ).toEqual({
      type: "surface_list",
      hostId: "unavailable",
      requestId: "scoped",
      surfaces: [],
    });
    expect(() => viewer.handle(request("ai"))).toThrow("control access denied");
    expect(() => executor.handle(watchRequest("direct"))).toThrow("watch access denied");
    const lease = grant(executor, "ai");
    expect(executor.authorizeAi(target, lease.leaseId)).toEqual(lease);
    expect(() => other.authorizeAi(target, lease.leaseId)).toThrow("control lease required");
    expect(viewer.handle({ type: "surface_list" })).toEqual({
      type: "surface_list",
      surfaces: [{ ...info, controlMode: "ai", leaseExpiresAt: lease.expiresAt }],
    });
    expect(executor.access.state).toHaveBeenLastCalledWith({
      type: "surface_state",
      surface: { ...info, controlMode: "ai", lease, leaseExpiresAt: lease.expiresAt },
    });
    router.close();
  });

  it("grants one controller and revokes AI before accepting human input", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const ai = client(false, "ai");
    const second = client(false, "ai");
    const human = client(true, "human");
    const otherHuman = client(true, "human");
    const aiLease = grant(ai, "ai");
    expect(grant(ai, "ai")).toEqual(aiLease);
    expect(() => grant(second, "ai")).toThrow("already controlled");
    expect(() => human.handle(input(aiLease))).toThrow("control lease required");
    const humanLease = grant(human, "human");
    expect(notify.mock.calls.map(([m]) => m)).toEqual([
      { ...request("ai"), lease: aiLease },
      {
        ...target,
        type: "surface_lease_revoke",
        leaseId: aiLease.leaseId,
        reason: "human_takeover",
      },
      { ...request("human"), lease: humanLease },
    ]);
    expect(() => ai.authorizeAi(target, aiLease.leaseId)).toThrow("control lease required");
    expect(() => grant(ai, "ai")).toThrow("already controlled");
    expect(() => grant(otherHuman, "human")).toThrow("already controlled");
    expect(() => otherHuman.handle(input(humanLease))).toThrow("control lease required");
    void human.handle(input(humanLease));
    expect(notify).toHaveBeenLastCalledWith(input(humanLease));
    expect(() =>
      human.handle({ ...input(humanLease), input: { type: "move", x: 800, y: 0 } }),
    ).toThrow("outside");
    router.close();
  });

  it("expires exactly at the deadline and rejects stale revocations and invalid TTLs", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const ai = client(false, "ai");
    const human = client(true, "human");
    for (const ttlMs of [-1, 0, 0.5, Infinity, maxSurfaceLeaseMs + 1])
      expect(() => ai.handle(request("ai", ttlMs))).toThrow();
    const first = grant(ai, "ai", 40);
    expect(first.expiresAt - first.grantedAt).toBe(40);
    vi.advanceTimersByTime(39);
    expect(ai.authorizeAi(target, first.leaseId)).toEqual(first);
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenLastCalledWith({
      ...target,
      type: "surface_lease_revoke",
      leaseId: first.leaseId,
      reason: "expired",
    });
    expect(() => ai.authorizeAi(target, first.leaseId)).toThrow();
    const next = grant(ai, "ai");
    const revoke = { ...target, type: "surface_lease_revoke", reason: "emergency_stop" };
    expect(() => human.handle({ ...revoke, leaseId: first.leaseId })).toThrow("lease changed");
    expect(ai.authorizeAi(target, next.leaseId)).toEqual(next);
    void human.handle(revoke);
    expect(notify).toHaveBeenLastCalledWith({ ...revoke, leaseId: next.leaseId });
    expect(() => ai.authorizeAi(target, next.leaseId)).toThrow();
    router.close();
  });

  it("expires synchronously on authorization when a timer has not run", () => {
    vi.useFakeTimers();
    const { client, router } = harness();
    const ai = client(false, "ai");
    const lease = grant(ai, "ai", 40);
    vi.setSystemTime(lease.expiresAt);
    expect(() => ai.authorizeAi(target, lease.leaseId)).toThrow("control lease required");
    router.close();
  });

  it("expires a lease on elapsed time even when the wall clock moves backwards", () => {
    vi.useFakeTimers();
    const { client, router } = harness();
    const ai = client(false, "ai");
    const lease = grant(ai, "ai", 100);
    vi.setSystemTime(lease.grantedAt - 1000);
    vi.advanceTimersByTime(100);
    expect(() => ai.authorizeAi(target, lease.leaseId)).toThrow("control lease required");
    router.close();
  });

  it("does not send a new lease when its owner disconnects during expiry of the previous lease", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const viewer = client(true, "human");
    const lease = grant(viewer, "human", 25);
    vi.setSystemTime(lease.expiresAt);
    notify.mockImplementationOnce(() => viewer.disconnect());
    expect(() => viewer.handle(request("human"))).toThrow("client disconnected");
    expect(notify.mock.calls.map(([message]) => message.type)).toEqual([
      "surface_lease_grant",
      "surface_lease_revoke",
    ]);
    router.close();
  });

  it("aggregates watcher routes, removes stale watchers and stops the last stream", () => {
    const { client, notify, router, device } = harness();
    const direct = client(true);
    const relay = client(true);
    const server = client(true);
    const watch = (tier: string) => ({ ...target, type: "surface_watch", tier });
    void server.handle(watchRequest("server"));
    void direct.handle(watchRequest("direct"));
    void direct.handle(watchRequest("direct"));
    void relay.handle(watchRequest("relay"));
    expect(device.viewers(info.id).map((viewer) => viewer.tier)).toEqual([
      "server",
      "direct",
      "relay",
    ]);
    relay.disconnect();
    direct.access.canWatch.mockReturnValue(false);
    expect(device.viewers(info.id)).toEqual([{ tier: "server", client: server.access }]);
    void server.handle({ ...target, type: "surface_unwatch" });
    expect(notify.mock.calls.map(([m]) => m)).toEqual([
      watch("server"),
      watch("direct"),
      watch("relay"),
      watch("direct"),
      watch("server"),
      { ...target, type: "surface_unwatch" },
    ]);
    router.close();
  });

  it("revokes the closing viewer's human lease before its grant acknowledgement arrives", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const viewer = client(true, "human");
    const other = client(true, "human");
    const ai = client(true, "ai");
    const watch = watchRequest("direct");
    const unwatch = { ...target, type: "surface_unwatch" };
    void viewer.handle(watch);
    void other.handle(watch);
    const grantReply = viewer.handle(request("human"));
    void other.handle(unwatch);
    expect(notify.mock.lastCall?.[0].type).toBe("surface_lease_grant");
    void viewer.handle(unwatch);
    if (!grantReply || !("leaseId" in grantReply)) throw Error("Expected a grant acknowledgement");
    expect(notify.mock.calls.slice(-2).map(([message]) => message)).toEqual([
      {
        ...target,
        type: "surface_lease_revoke",
        leaseId: grantReply.leaseId,
        reason: "viewer_unwatched",
      },
      unwatch,
    ]);
    expect(() => viewer.handle(input(grantReply))).toThrow("control lease required");
    void ai.handle(watch);
    const aiLease = grant(ai, "ai");
    void ai.handle(unwatch);
    expect(ai.authorizeAi(target, aiLease.leaseId)).toEqual(aiLease);
    router.close();
  });

  it("closes the device link if unwatch cannot deliver a human revocation", () => {
    vi.useFakeTimers();
    const { client, notify, close, router } = harness();
    const human = client(true, "human");
    void human.handle(watchRequest("direct"));
    grant(human, "human");
    notify.mockImplementationOnce(() => {
      throw Error("transport failed");
    });
    expect(() => human.handle({ ...target, type: "surface_unwatch" })).toThrow(
      "device disconnected",
    );
    expect(close).toHaveBeenCalledOnce();
    expect(human.handle({ type: "surface_list" })).toEqual({ type: "surface_list", surfaces: [] });
    router.close();
  });

  it("cancels a takeover when a local unwatch arrives during the AI revocation", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const ai = client(false, "ai");
    const human = client(true, "human");
    void human.handle(watchRequest("direct"));
    grant(ai, "ai");
    notify.mockImplementationOnce(() => {
      void human.handle({ ...target, type: "surface_unwatch" });
    });
    expect(() => human.handle(request("human"))).toThrow("lease revoked");
    expect(notify.mock.calls.map(([message]) => message.type)).toEqual([
      "surface_watch",
      "surface_lease_grant",
      "surface_lease_revoke",
      "surface_unwatch",
    ]);
    router.close();
  });

  it.each([undefined, "stale_id"])(
    "handles a takeover stop with lease ID %s without losing lease ID scoping",
    (leaseId) => {
      vi.useFakeTimers();
      const { client, notify, router } = harness();
      const ai = client(false, "ai");
      const human = client(true, "human");
      const old = grant(ai, "ai");
      notify.mockImplementationOnce((message) => {
        expect(message).toMatchObject({
          type: "surface_lease_revoke",
          leaseId: old.leaseId,
          reason: "human_takeover",
        });
        void human.handle({
          ...target,
          type: "surface_lease_revoke",
          leaseId,
          reason: "emergency_stop",
        });
      });

      if (leaseId) {
        const lease = grant(human, "human");
        expect(human.handle({ type: "surface_list" })).toMatchObject({
          surfaces: [{ controlMode: "human", lease }],
        });
      } else {
        expect(() => human.handle(request("human"))).toThrow("Surface control lease revoked");
        expect(human.handle({ type: "surface_list" })).toEqual({
          type: "surface_list",
          surfaces: [{ ...info, controlMode: "idle" }],
        });
        expect(notify.mock.calls.map(([message]) => message.type)).toEqual([
          "surface_lease_grant",
          "surface_lease_revoke",
        ]);
      }
      router.close();
    },
  );

  it("keeps the AI lease when the viewer unwatches before human takeover is authorized", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const ai = client(false, "ai");
    const human = client(true, "human");
    void human.handle(watchRequest("direct"));
    const lease = grant(ai, "ai");
    human.access.canControl.mockImplementationOnce(() => {
      void human.handle({ ...target, type: "surface_unwatch" });
      return true;
    });
    expect(() => human.handle(request("human"))).toThrow("lease revoked");
    expect(notify.mock.calls.map(([message]) => message.type)).toEqual([
      "surface_watch",
      "surface_lease_grant",
      "surface_unwatch",
    ]);
    expect(ai.authorizeAi(target, lease.leaseId)).toEqual(lease);
    router.close();
  });

  it("rechecks snapshot access when the device reply arrives", async () => {
    const { client, pull, router } = harness();
    const viewer = client(true);
    const request = { ...target, type: "surface_snapshot" };
    await expect(viewer.handle(request)).rejects.toThrow("requires a server watch");
    void viewer.handle(watchRequest("server"));
    await expect(viewer.handle(request)).resolves.toEqual(snapshot);
    let respond!: (value: SurfaceSnapshotReply) => void;
    pull.mockReturnValueOnce(
      new Promise<SurfaceSnapshotReply>((resolve) => {
        respond = resolve;
      }),
    );
    const pending = viewer.handle(request);
    void viewer.handle({ ...target, type: "surface_unwatch" });
    void viewer.handle(watchRequest("server"));
    respond(snapshot);
    await expect(pending).rejects.toThrow("watch ended");
    router.close();
  });

  it("invalidates disconnected principals and devices without restoring a lease", () => {
    vi.useFakeTimers();
    const { client, device, attach, notify, router } = harness();
    const ai = client(true, "ai");
    void ai.handle(watchRequest("relay"));
    const old = grant(ai, "ai");
    ai.disconnect();
    expect(notify.mock.calls.slice(-2).map(([m]) => m)).toEqual([
      {
        ...target,
        type: "surface_lease_revoke",
        leaseId: old.leaseId,
        reason: "controller_disconnected",
      },
      { ...target, type: "surface_unwatch" },
    ]);
    const current = client(true, "ai");
    const lease = grant(current, "ai");
    device.disconnect();
    expect(() => current.authorizeAi(target, lease.leaseId)).toThrow("unavailable");
    const reconnected = attach();
    expect(() => device.register(info)).toThrow("disconnected");
    reconnected.register(info);
    device.disconnect();
    expect(current.handle({ type: "surface_list" })).toMatchObject({
      surfaces: [{ available: true, controlMode: "idle" }],
    });
    expect(() => current.authorizeAi(target, lease.leaseId)).toThrow("control lease required");
    expect(() => ai.handle(request("ai"))).toThrow("client disconnected");
    router.close();
  });

  it("finishes disconnect cleanup if the device transport fails", () => {
    vi.useFakeTimers();
    const { client, notify, router } = harness();
    const ai = client(true, "ai");
    grant(ai, "ai");
    notify.mockImplementationOnce(() => {
      throw Error("connection lost");
    });
    expect(() => ai.disconnect()).not.toThrow();
    const viewer = client(true);
    expect(viewer.handle({ type: "surface_list" })).toEqual({ type: "surface_list", surfaces: [] });
    router.close();
  });
});

it("validates and strips fields from untrusted input", () => {
  expect(
    sanitizeSurfaceHumanInput({ type: "click", x: 1.5, y: 2, cookies: "private" }, info),
  ).toEqual({
    type: "click",
    x: 1.5,
    y: 2,
  });
  expect(
    sanitizeSurfaceHumanInput({ type: "key", key: "A", modifiers: ["Alt", "Alt"] }, info),
  ).toEqual({
    type: "key",
    key: "A",
    modifiers: ["Alt"],
  });
  const invalid = [
    { type: "move", x: NaN, y: 0 },
    { type: "move", x: -1, y: 0 },
    { type: "move", x: 0, y: 600 },
    { type: "scroll", x: 0, y: 0, deltaX: Infinity, deltaY: 0 },
    { type: "key", key: "Space", modifiers: ["Other"] },
    { type: "text", text: "\u0000" },
    { type: "swipe", x1: 0, y1: 0, x2: 800, y2: 20 },
    { type: "swipe", x1: 0, y1: 0, x2: 80, y2: 20, durationMs: 2500 },
  ];
  for (const input of invalid) expect(() => sanitizeSurfaceHumanInput(input, info)).toThrow();
});

it("bundles the center Surface router for a Worker with no Node or native imports", () => {
  const { metafile } = buildSync({
    absWorkingDir: path.resolve(__dirname, "../.."),
    entryPoints: ["server/core/surface/router.ts"],
    alias: { "yoke-wire": "./wire/src" },
    platform: "browser",
    bundle: true,
    write: false,
    metafile: true,
  });
  expect(
    Object.keys(metafile.inputs)
      .filter((file) => file.startsWith("server/") || file.startsWith("wire/"))
      .sort(),
  ).toEqual([
    "server/core/surface/router.ts",
    "wire/src/kernel/bindings.ts",
    "wire/src/protocol/input-receipt.ts",
    "wire/src/protocol/surface-approval.ts",
    "wire/src/protocol/surface.ts",
    "wire/src/transport/peer-owner.ts",
  ]);
  expect(Object.values(metafile.outputs).flatMap((output) => output.imports)).toEqual([]);
});
