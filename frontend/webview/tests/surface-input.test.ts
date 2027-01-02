import { afterEach, expect, it, vi } from "vitest";
import { INPUT_TIMEOUT_MS } from "yoke-wire/kernel/bindings";
import { createSurfaceTransport } from "../src/surface/transport";
import type { SurfaceRequest } from "../src/surface/types";

const target = { hostId: "device", surfaceId: "desktop" };
const input = { type: "key", key: "Enter" } as const;

function control() {
  vi.useFakeTimers();
  let receive!: (message: unknown) => void;
  const packets: SurfaceRequest[] = [];
  const transport = createSurfaceTransport({
    localNode: null,
    center: {
      connected: () => true,
      disconnect: vi.fn(),
      send(packet) {
        packets.push(packet);
        return true;
      },
      request: () => false,
      subscribe(listener) {
        receive = listener;
        return () => {};
      },
    },
  });
  const watch = transport.watch(target, vi.fn());
  watch.takeOver();
  receive({
    type: "surface_state",
    surface: {
      id: target.surfaceId,
      hostId: target.hostId,
      kind: "desktop",
      title: "Screen",
      width: 800,
      height: 600,
      available: true,
      controlMode: "human",
      lease: {
        leaseId: "owner",
        holder: "human",
        grantedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    },
  });
  const receipt = (inputSeq: number, leaseId = "owner", status = "applied") =>
    receive({ ...target, type: "surface_input_receipt", inputSeq, leaseId, status });
  const sent = () => packets.filter((p) => p.type === "surface_human_input").map((p) => p.inputSeq);
  return { packets, sent, watch, receipt };
}

afterEach(() => vi.useRealTimers());

it("pauses after 32 inputs and advances only with matching committed watermarks", () => {
  const { watch, sent, receipt } = control();
  for (let i = 0; i < 60; i++) expect(watch.input("owner", input)).toBe(true);
  expect(sent()).toHaveLength(32);
  receipt(32, "someone-else");
  receipt(33);
  expect(sent()).toHaveLength(32);
  receipt(1, "owner", "stale");
  receipt(1);
  expect(sent()).toHaveLength(33);
  receipt(2, "owner", "failed");
  expect(sent()).toHaveLength(34);
  receipt(32);
  expect(sent()).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  watch.close();
});

it.each(["gap", "overflow", "handoff", "disconnect"] as const)(
  "discards pending input on %s",
  (event) => {
    const { watch, sent, packets, receipt } = control();
    for (let i = 0; i < 40; i++) expect(watch.input("owner", input)).toBe(true);
    if (event === "gap") vi.advanceTimersByTime(INPUT_TIMEOUT_MS);
    if (event === "overflow") receipt(33, "owner", "reset");
    if (event === "handoff") watch.handBack();
    if (event === "disconnect") watch.close();
    receipt(32);
    expect(sent()).toHaveLength(32);
    expect(watch.input("owner", input)).toBe(false);
    if (event === "gap" || event === "overflow")
      expect(packets.at(-1)).toMatchObject({
        type: "surface_lease_revoke",
        leaseId: "owner",
        reason: "input_reset",
      });
    watch.close();
  },
);

it("advances InputWindow immediately from surface_input_receipt over the peer DataChannel", async () => {
  vi.useFakeTimers();
  let receiveCenter!: (message: unknown) => void;
  let receivePeer!: (message: unknown) => void;
  const packets: SurfaceRequest[] = [];
  const transport = createSurfaceTransport({
    localNode: null,
    center: {
      connected: () => true,
      disconnect: vi.fn(),
      send(packet) {
        packets.push(packet);
        return true;
      },
      request: () => false,
      subscribe(listener) {
        receiveCenter = listener;
        return () => {};
      },
    },
    connectPeer: (_target, receive) => {
      receivePeer = receive;
      return Promise.resolve({
        route: "direct",
        sendInput(packet) {
          packets.push(packet);
          return true;
        },
        close() {},
      });
    },
  });
  const watch = transport.watch(target, vi.fn());
  await vi.waitFor(() => expect(receivePeer).toBeDefined());
  watch.takeOver();
  receiveCenter({
    type: "surface_state",
    surface: {
      id: target.surfaceId,
      hostId: target.hostId,
      kind: "desktop",
      title: "Screen",
      width: 800,
      height: 600,
      available: true,
      controlMode: "human",
      lease: {
        leaseId: "owner",
        holder: "human",
        grantedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    },
  });
  const sent = () => packets.filter((p) => p.type === "surface_human_input").map((p) => p.inputSeq);
  for (let i = 0; i < 40; i++) expect(watch.input("owner", input)).toBe(true);
  expect(sent()).toHaveLength(32);
  receivePeer({
    ...target,
    type: "surface_input_receipt",
    leaseId: "owner",
    inputSeq: 32,
    status: "applied",
  });
  expect(sent()).toHaveLength(40);
  watch.close();
});
