import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { maxSurfacePeers, type SurfaceNodeNotification } from "yoke-wire/protocol/surface";
import { SurfaceRouter } from "../core/surface/router";

const target = { hostId: "office-windows", surfaceId: "desktop:primary" };

function fixture() {
  const router = new SurfaceRouter();
  const notify = vi.fn<(message: SurfaceNodeNotification) => void>();
  const device = router.connectDevice({
    hostId: target.hostId,
    notify,
    snapshot: vi.fn(),
    lan: (message) =>
      Promise.resolve({
        ...message,
        ticket: randomUUID(),
        endpoints: ["wss://192.168.12.24:46991/api/direct/surface"],
        certificate: "test certificate",
      }),
    close: vi.fn(),
  });
  device.register(
    {
      id: target.surfaceId,
      title: "Office",
      hostId: target.hostId,
      kind: "desktop",
      available: true,
      width: 3840,
      height: 2160,
      stream: "video",
      lan: true,
    },
    4,
  );
  return { router, notify, device };
}

it("keeps LAN renewal bound to the current watch and withdraws it on permission change", async () => {
  const { router, notify } = fixture();
  const canWatch = vi.fn(() => true);
  const viewer = router.connectClient({ canWatch, canControl: () => false, state: vi.fn() });
  const outsider = router.connectClient({
    canWatch: () => true,
    canControl: () => false,
    state: vi.fn(),
  });
  const grant = await viewer.handle({ ...target, type: "surface_lan", requestId: randomUUID() });
  expect(grant).toMatchObject({
    type: "surface_lan",
    hostId: target.hostId,
    surfaceId: target.surfaceId,
  });
  const session = (grant as { session: string }).session;
  const select = () => ({
    ...target,
    type: "surface_watch",
    requestId: randomUUID(),
    tier: "direct",
    lan: session,
  });
  expect(() => outsider.handle(select())).toThrow("Surface LAN session is unavailable");
  await viewer.handle(select());
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ lan: [{ session, active: true, renewal: 1 }] }),
  );
  await viewer.handle(select());
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ lan: [{ session, active: true, renewal: 2 }] }),
  );
  canWatch.mockReturnValue(false);
  router.revalidateDelegations();
  expect(notify).toHaveBeenLastCalledWith({ ...target, type: "surface_unwatch" });
  expect(() => viewer.handle(select())).toThrow("Surface watch access denied");
  router.close();
});

it("rejects excess racing candidates without exceeding the node binding limit", async () => {
  const { router, notify } = fixture();
  const peer = () => ({ page: randomUUID(), link: randomUUID(), channel: randomUUID() });
  const viewer = () =>
    router.connectClient({
      canWatch: () => true,
      canControl: () => false,
      state: vi.fn(),
      bindPeer: (_target, { link, channel }) => ({
        binding: { link, channel, owner: { kind: "browser", id: "a".repeat(64) } },
        close: vi.fn(),
      }),
    });
  const watch = (tier: "direct" | "relay") => ({
    ...target,
    type: "surface_watch",
    requestId: randomUUID(),
    tier,
    candidate: true,
    peer: peer(),
  });
  for (let index = 0; index < maxSurfacePeers / 2; index++) {
    const client = viewer();
    await client.handle(watch("direct"));
    await client.handle(watch("relay"));
  }
  expect(() => viewer().handle(watch("direct"))).toThrow("Surface peer capacity exhausted");
  expect(notify.mock.lastCall?.[0]).toMatchObject({ type: "surface_watch", tier: "relay" });
  const last = notify.mock.lastCall?.[0];
  expect(last?.type === "surface_watch" && last.peers?.length).toBe(maxSurfacePeers);
  expect(router.available(target.hostId)).toBe(true);
  router.close();
});
