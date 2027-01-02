import { useSurfaceZoom } from "../src/surface/useSurfaceZoom";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveViewport } from "../src/surface/LiveViewport";
import {
  createSurfaceTransport,
  type ConnectSurfacePeer,
  type SurfaceCenter,
} from "../src/surface/transport";
import type {
  SurfaceInfo,
  SurfaceLease,
  SurfaceRequest,
  SurfaceRouteTier,
} from "../src/surface/types";

const anyWatchId: unknown = expect.stringMatching(/^\S{1,256}$/);
const phone: SurfaceInfo = {
  id: "android:screen",
  hostId: "phone",
  kind: "android",
  title: "Android",
  width: 1080,
  height: 1920,
  available: true,
  controlMode: "idle",
};
const target = { hostId: phone.hostId, surfaceId: phone.id };
const workspaceId = "work";
const urlOf = vi.fn<(blob: Blob) => string>();
const revoke = vi.fn<(url: string) => void>();

function setup(tier: SurfaceRouteTier = "server", deferPeer = false) {
  let receive: ((packet: unknown) => void) | undefined;
  let receivePeer: ((packet: unknown) => void) | undefined;
  let peerLost: (() => void) | undefined;
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  const disconnectCenter = vi.fn();
  const queries = new Map<
    Parameters<SurfaceCenter["request"]>[0]["type"],
    (packet: unknown) => void
  >();
  const center: SurfaceCenter = {
    connected: () => true,
    send,
    disconnect: disconnectCenter,
    request(query, reply) {
      if (!send(query)) return false;
      queries.set(query.type, reply);
      return true;
    },
    subscribe(listener) {
      receive = listener;
      return () => {
        receive = undefined;
      };
    },
  };
  const connectPeer: ConnectSurfacePeer | undefined =
    tier === "server"
      ? undefined
      : (_target, listener, disconnected) => {
          if (deferPeer)
            return new Promise((_, reject) => {
              peerLost = () => reject(new Error("Peer unavailable"));
            });
          receivePeer = listener;
          peerLost = disconnected;
          return Promise.resolve({
            route: tier,
            close: () => {
              receivePeer = undefined;
            },
          });
        };
  const anotherTransport = () => createSurfaceTransport({ center, connectPeer, localNode: null });
  const transport = anotherTransport();
  const respond = (type: "surface_list" | "surface_snapshot", packet: unknown) => {
    const reply = queries.get(type);
    queries.delete(type);
    reply?.(packet);
  };
  const packets = () => send.mock.calls.map(([packet]) => packet);
  const state = (lease?: SurfaceLease, surface = phone, geometryEpoch?: number, seq?: number) =>
    act(() =>
      receive?.({
        type: "surface_state",
        geometryEpoch,
        seq,
        surface: { ...surface, lease, controlMode: lease?.holder ?? surface.controlMode },
      }),
    );
  return {
    center,
    transport,
    anotherTransport,
    send,
    disconnectCenter,
    packets,
    state,
    error: (operation: string, hostId = phone.hostId) =>
      act(() => receive?.({ type: "surface_error", operation, ...target, hostId })),
    listReply: () => queries.get("surface_list"),
    snapshotReply: () => queries.get("surface_snapshot"),
    list: (surface = phone) =>
      act(() => respond("surface_list", { type: "surface_list", surfaces: [surface] })),
    enumeration: (surface = phone) =>
      act(() => receive?.({ type: "surface_list", surfaces: [surface] })),
    disconnect: () => act(() => peerLost?.()),
    inputs: () =>
      packets().filter(
        (packet): packet is Extract<SurfaceRequest, { type: "surface_human_input" }> =>
          packet.type === "surface_human_input",
      ),
    frame: (
      seq: number,
      activeTier = tier,
      size = { width: 360, height: 640 },
      {
        mime = "image/webp",
        msgId,
        timestamp = Date.now(),
        geometryEpoch,
        snapshot = false,
        surface = phone,
      }: {
        mime?: string;
        msgId?: string;
        timestamp?: number;
        geometryEpoch?: number;
        snapshot?: boolean | ((packet: unknown) => void);
        surface?: SurfaceInfo;
      } = {},
    ) => {
      const previous = new Set(screen.queryAllByRole("img"));
      void act(() => {
        const packet = {
          type: "surface_frame",
          hostId: surface.hostId,
          msgId,
          geometryEpoch,
          meta: {
            surfaceId: surface.id,
            seq,
            timestamp,
            mime,
            ...size,
            tier: activeTier,
            bytes: 3,
          },
          data: "KBUK",
        };
        if (typeof snapshot === "function") snapshot(packet);
        else if (snapshot) respond("surface_snapshot", packet);
        else (activeTier === "server" ? receive : receivePeer)?.(packet);
      });
      if (mime === "image/webp")
        for (const image of screen.queryAllByRole<HTMLImageElement>("img"))
          if (!previous.has(image)) loadImage(image, size);
    },
    overlay: (seq: number, fields: Record<string, unknown>, coordinateSpace?: string) =>
      act(() =>
        receive?.({
          type: "surface_overlay",
          hostId: phone.hostId,
          coordinateSpace,
          overlay: {
            surfaceId: phone.id,
            seq,
            timestamp: Date.now(),
            ...fields,
          },
        }),
      ),
  };
}

function lease(holder: SurfaceLease["holder"], leaseId: string = holder, ttl = 60_000) {
  return { leaseId, holder, workspaceId, grantedAt: Date.now(), expiresAt: Date.now() + ttl };
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function pair(
  live: ReturnType<typeof setup>,
  otherWorkspace = workspaceId,
  transport = live.transport,
) {
  render(
    <>
      <div data-testid="first">
        <LiveViewport
          surface={phone}
          transport={live.transport}
          workspaceId={workspaceId}
          canControl
          defaultOpen
        />
      </div>
      <div data-testid="second">
        <LiveViewport
          surface={phone}
          transport={transport}
          workspaceId={otherWorkspace}
          canControl
          defaultOpen
        />
      </div>
    </>,
  );
  return {
    first: within(screen.getByTestId("first")),
    second: within(screen.getByTestId("second")),
  };
}

function canvas() {
  const element = screen.getByRole("group", { name: "Android screen" });
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 270, 480));
  return element;
}

function loadImage(image: HTMLImageElement, { width, height }: { width: number; height: number }) {
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: width },
    naturalHeight: { configurable: true, value: height },
  });
  fireEvent.load(image);
}

function pointer(
  type: string,
  element: HTMLElement,
  clientX: number,
  clientY: number,
  pointerId: number,
) {
  const event = new MouseEvent(type, {
    clientX,
    clientY,
    button: 0,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(element, event);
}

function tap(element: HTMLElement, clientX: number, clientY: number, pointerId = 1) {
  pointer("pointerdown", element, clientX, clientY, pointerId);
  pointer("pointerup", element, clientX, clientY, pointerId);
}

beforeEach(() => {
  urlOf.mockReset().mockImplementation(() => `blob:frame-${urlOf.mock.calls.length}`);
  revoke.mockReset();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = urlOf;
      static revokeObjectURL = revoke;
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("subscribes only while the preview is open and blocks pointer and keyboard input in watch mode", () => {
  const live = setup();
  const ui = render(<LiveViewport surface={phone} transport={live.transport} canControl />);
  expect(live.packets()).toEqual([]);
  expect(button("View screen").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button("View screen"));
  expect(live.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...target, tier: "server" },
    { type: "surface_snapshot", ...target },
  ]);
  expect(screen.getByText("View only")).toBeTruthy();
  live.frame(1);
  const stage = canvas();
  tap(stage, 50, 120);
  fireEvent.keyDown(stage, { key: "x", code: "KeyX" });
  live.state(lease("ai"));
  expect(screen.getByText("AI control")).toBeTruthy();
  expect(screen.getByRole("timer", { name: "Time remaining" }).textContent).toBe("60s");
  tap(stage, 50, 120);
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("Close preview"));
  expect(live.packets().at(-1)).toEqual({ type: "surface_unwatch", ...target });
  live.frame(2);
  expect(urlOf).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  ui.unmount();
  expect(live.packets().filter((packet) => packet.type === "surface_unwatch")).toHaveLength(1);
});

it("invalidates Android snapshots on stop and never restores a stale reply or input", () => {
  const live = setup();
  const active = { ...phone, projection: "active" } as const;
  render(
    <LiveViewport
      surface={active}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  expect(live.snapshotReply()).toBeDefined();
  live.frame(1, "server", undefined, { snapshot: true });
  fireEvent.click(button("Take control"));
  expect(screen.getByText("Waiting for phone approval to take control")).toBeTruthy();
  live.error("surface_lease_grant", "other");
  expect(button("Take control").disabled).toBe(true);
  live.error("surface_lease_grant");
  expect(screen.getByRole("alert").textContent).toContain("The phone denied control");
  expect(screen.queryByText("Waiting for phone approval to take control")).toBeNull();
  expect(button("Take control").disabled).toBe(false);
  fireEvent.click(button("Take control"));
  live.state(lease("human"), active);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("Get snapshot"));
  const reply = live.snapshotReply();
  expect(reply).toBeDefined();
  live.state(undefined, { ...phone, projection: "idle" });
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(button("Take control").disabled).toBe(true);
  live.frame(2);
  expect(screen.queryByRole("img")).toBeNull();
  live.state(undefined, active);
  live.frame(3, "server", undefined, { geometryEpoch: 0, snapshot: reply });
  live.state(undefined, active, 0);
  expect(screen.queryByRole("img")).toBeNull();
});

it("shows notification permission blockers from the phone for sharing and control", () => {
  const live = setup();
  const prompt =
    "Notifications are disabled on the phone. Open Yoke on the phone to review the request.";
  render(<LiveViewport surface={phone} transport={live.transport} canControl defaultOpen />);

  live.state(undefined, {
    ...phone,
    projection: "requesting",
    approval: { kind: "projection", status: "notifications_blocked" },
  });
  expect(screen.getByText(prompt)).toBeTruthy();

  const active = { ...phone, projection: "active" } as const;
  live.state(undefined, active);
  expect(screen.queryByText(prompt)).toBeNull();
  live.frame(1, "server", undefined, { snapshot: true });
  fireEvent.click(button("Take control"));
  expect(screen.getByText("Waiting for phone approval to take control")).toBeTruthy();
  live.state(undefined, {
    ...active,
    approval: { kind: "control", status: "notifications_blocked", leaseId: "phone-request" },
  });
  expect(screen.getByText(prompt)).toBeTruthy();
  live.error("surface_lease_grant");
  live.state(undefined, active);
  expect(screen.queryByText(prompt)).toBeNull();
  expect(button("Take control").disabled).toBe(false);
});

it("uses one server watch and first snapshot across viewers, never after closing or refusal", () => {
  const live = setup();
  const standby = { ...phone, projection: "idle" } as const;
  const view = render(
    <>
      <LiveViewport surface={standby} transport={live.transport} defaultOpen />
      <LiveViewport surface={standby} transport={live.transport} defaultOpen />
    </>,
  );
  live.state(undefined, { ...phone, projection: "requesting" });
  live.state(undefined, standby);
  expect(live.packets()).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...target, tier: "server" },
  ]);
  const reopen = () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Close preview" })[1]);
    fireEvent.click(button("View screen"));
  };
  reopen();
  reopen();
  expect(live.packets()).toEqual(
    Array(2).fill({
      type: "surface_watch",
      requestId: anyWatchId,
      ...target,
      tier: "server",
    }),
  );
  live.state(undefined, { ...phone, projection: "active" });
  live.state(undefined, { ...phone, projection: "active" });
  reopen();
  expect(live.packets()).toHaveLength(3);
  expect(live.packets()[2]).toEqual({ type: "surface_snapshot", ...target });
  view.unmount();
  live.state(undefined, { ...phone, projection: "active" });
  expect(live.packets().at(-1)).toEqual({ type: "surface_unwatch", ...target });
});

it("refreshes a rotated phone snapshot once and cancels refresh on manual request, stop or close", () => {
  vi.useFakeTimers();
  const live = setup();
  const active = { ...phone, projection: "active", geometryEpoch: 1 } as const;
  const rotated = { ...active, width: 1920, height: 1080 };
  const view = render(<LiveViewport surface={active} transport={live.transport} defaultOpen />);
  const snapshots = () => live.packets().filter(({ type }) => type === "surface_snapshot");
  live.frame(1, "server", undefined, { geometryEpoch: 1, snapshot: true });
  live.state(undefined, rotated, 2);
  live.state(undefined, rotated, 3);
  expect(screen.queryByRole("img")).toBeNull();
  expect(snapshots()).toHaveLength(1);
  act(() => {
    vi.advanceTimersByTime(350);
  });
  expect(snapshots()).toHaveLength(2);
  live.frame(2, "server", { width: 640, height: 360 }, { geometryEpoch: 3, snapshot: true });
  expect(screen.getByRole("img")).toBeTruthy();
  live.state(undefined, active, 4);
  fireEvent.click(button("Get snapshot"));
  act(() => {
    vi.advanceTimersByTime(350);
  });
  expect(snapshots()).toHaveLength(3);
  live.state(undefined, rotated, 5);
  live.state(undefined, { ...rotated, projection: "idle" }, 5);
  act(() => {
    vi.advanceTimersByTime(350);
  });
  expect(snapshots()).toHaveLength(3);
  live.state(undefined, active, 6);
  live.state(undefined, rotated, 7);
  view.unmount();
  act(() => {
    vi.advanceTimersByTime(350);
  });
  expect(snapshots()).toHaveLength(4);
});

it("explains the local AI scope for a WebView bridge takeover", () => {
  const live = setup();
  let receive: (packet: string) => void;
  const postMessage = vi.fn();
  const transport = createSurfaceTransport({
    center: live.center,
    localNode: {
      hostId: phone.hostId,
      bridge: {
        hostId: phone.hostId,
        postMessage,
        onMessage(handler) {
          receive = handler;
          return () => {};
        },
      },
    },
  });
  render(<LiveViewport surface={phone} transport={transport} canControl defaultOpen />);
  fireEvent.click(button("Take control"));
  act(() =>
    receive(
      JSON.stringify({
        type: "surface_state",
        surface: {
          ...phone,
          lease: { ...lease("human"), workspaceId: undefined },
          controlMode: "human",
        },
      }),
    ),
  );
  expect(screen.getByText("Giving control to AI authorizes the local task only.")).toBeTruthy();
  fireEvent.click(button("Return to AI"));
  expect(screen.getByText("Waiting for approval for local AI control")).toBeTruthy();
  act(() => receive(JSON.stringify({ type: "surface_state", surface: phone })));
  expect(postMessage).toHaveBeenLastCalledWith(
    JSON.stringify({ type: "surface_lease_grant", holder: "ai", ttlMs: 60_000, ...target }),
  );
  expect(live.packets()).toEqual([]);
});

it("shows a small AI cue in original coordinates before the first Android frame", () => {
  const live = setup();
  const { container } = render(
    <LiveViewport surface={phone} transport={live.transport} defaultOpen />,
  );
  live.state(lease("ai"));
  const cue = () => container.querySelector("svg.live-viewport-overlay line");
  live.overlay(1, {
    action: "tap",
    label: "打开设置",
    rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.125 },
    point: { x: 0.5, y: 0.25 },
  });
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("打开设置")).toBeTruthy();
  expect(container.querySelector("svg.live-viewport-overlay")?.getAttribute("viewBox")).toBe(
    "0 0 1080 1920",
  );
  expect(container.querySelector("rect")?.getAttribute("x")).toBe("270");
  expect(container.querySelector("rect")?.getAttribute("height")).toBe("240");
  expect(cue()?.getAttribute("x1")).toBe("540");
  expect(cue()?.getAttribute("y1")).toBe("480");
  live.overlay(2, {
    action: "swipe",
    label: "滑动",
    point: { x: 540, y: 1440 },
    endPoint: { x: 540, y: 480 },
  });
  expect(cue()?.getAttribute("y1")).toBe("480");
  expect(cue()?.getAttribute("y2")).toBe("480");
  expect(container.querySelector("svg.live-viewport-overlay marker")).toBeNull();
  expect(screen.queryByText("打开设置")).toBeNull();
  live.overlay(3, { action: "tap", label: "Near the origin", point: { x: 1, y: 1 } });
  expect(cue()?.getAttribute("x1")).toBe("1");
  expect(cue()?.getAttribute("y1")).toBe("1");
  live.overlay(4, { action: "tap", label: "Normalized edge", point: { x: 1, y: 0 } }, "normalized");
  expect(cue()?.getAttribute("x1")).toBe("1080");
});

it("waits for the requested human lease and maps click, swipe, text, wheel, and navigation", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  live.frame(1);
  const stage = canvas();
  const previous = lease("human", "other-session");
  live.state(previous);
  tap(stage, 155, 280);
  fireEvent.click(button("Take control"));
  expect(live.packets().at(-1)).toEqual({
    type: "surface_lease_grant",
    ...target,
    workspaceId,
    holder: "human",
    ttlMs: 60_000,
  });
  live.state(previous);
  live.state(undefined, { ...phone, controlMode: "human" });
  tap(stage, 155, 280);
  expect(live.inputs()).toHaveLength(0);
  live.state(lease("human", "granted"));
  expect(screen.getByText("Manual control")).toBeTruthy();
  expect(stage.tabIndex).toBe(0);
  tap(stage, 155, 280);
  pointer("pointerdown", stage, 87.5, 400, 2);
  pointer("pointermove", stage, 87.5, 160, 2);
  pointer("pointerup", stage, 87.5, 160, 2);
  fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
  fireEvent.keyDown(stage, { key: "é", code: "KeyE" });
  fireEvent.keyDown(stage, { key: "Enter", code: "Enter" });
  fireEvent.keyDown(stage, { key: "Tab", code: "Tab" });
  fireEvent.click(button("Back"));
  fireEvent.click(button("Home"));
  fireEvent.click(button("Remote text"));
  fireEvent.change(screen.getByRole("textbox", { name: "Remote text" }), {
    target: { value: "测试" },
  });
  fireEvent.click(button("Send"));
  expect(live.inputs().map(({ input }) => input)).toMatchObject([
    { type: "click", x: 540, y: 960, button: "left" },
    { type: "swipe", x1: 270, y1: 1440, x2: 270, y2: 480 },
    { type: "scroll", x: 540, y: 960, deltaX: 0, deltaY: 120 },
    { type: "text", text: "é" },
    { type: "key", key: "Enter", code: "Enter", modifiers: [] },
    { type: "nav", action: "back" },
    { type: "nav", action: "home" },
    { type: "text", text: "测试" },
  ]);
  expect(live.inputs().every(({ leaseId }) => leaseId === "granted")).toBe(true);
});

it("hides manual cues and prevents input to a stale portrait frame after rotation", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  live.overlay(2, { action: "tap", label: "字幕", point: { x: 40, y: 320 } });
  expect(screen.queryByText("字幕")).toBeNull();
  expect(stage.querySelector(".live-viewport-overlay")).toBeNull();
  expect(live.inputs()).toHaveLength(0);

  live.state(human, { ...phone, width: 1920, height: 1080 });
  live.frame(2);
  expect(screen.queryByRole("img")).toBeNull();
  tap(stage, 155, 280);
  expect(live.inputs()).toHaveLength(0);
  live.frame(3, "server", { width: 638, height: 359 });
  expect(screen.getByRole("img")).toBeTruthy();
  tap(stage, 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });
});

it("waits for the rotated surface dimensions when a new frame arrives first", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  live.frame(2, "server", { width: 640, height: 360 });
  expect(screen.queryByRole("img")).toBeNull();
  tap(stage, 155, 280);
  expect(live.inputs()).toHaveLength(0);
  live.state(human, { ...phone, width: 1920, height: 1080 });
  const image = screen.getByRole<HTMLImageElement>("img");
  expect(image.getAttribute("src")).toBe("blob:frame-2");
  loadImage(image, { width: 640, height: 360 });
  tap(stage, 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });
});

it("cancels a gesture if the embedded viewport moves between press and release", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  live.state(lease("human"));
  live.frame(1);
  const stage = canvas();
  pointer("pointerdown", stage, 155, 280, 1);
  live.overlay(1, { action: "tap", label: "Click", point: { x: 540, y: 960 } });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 70, 270, 480));
  pointer("pointerup", stage, 155, 280, 1);
  expect(live.inputs()).toHaveLength(0);
  tap(stage, 155, 310, 2);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 540, y: 960 });
});

it("cancels a folded takeover and waits for fresh control state before allowing another", async () => {
  const live = setup();
  render(
    <>
      <div data-testid="requesting">
        <LiveViewport surface={phone} transport={live.transport} canControl defaultOpen />
      </div>
      <div data-testid="observer">
        <LiveViewport surface={phone} transport={live.transport} defaultOpen />
      </div>
    </>,
  );
  const first = within(screen.getByTestId("requesting"));
  const second = within(screen.getByTestId("observer"));
  fireEvent.click(first.getByRole("button", { name: "Take control" }));
  expect(live.packets().at(-1)?.type).toBe("surface_lease_grant");
  fireEvent.click(first.getByRole("button", { name: "Close preview" }));
  expect(live.packets().slice(-3)).toEqual([
    { type: "surface_unwatch", ...target },
    { type: "surface_watch", requestId: anyWatchId, ...target, tier: "server" },
    { type: "surface_snapshot", ...target },
  ]);
  live.frame(1);
  expect(second.getByRole("img")).toBeTruthy();
  expect(first.queryByRole("img")).toBeNull();

  fireEvent.click(first.getByRole("button", { name: "View screen" }));
  const takeOver = first.getByRole<HTMLButtonElement>("button", { name: "Take control" });
  expect(takeOver.disabled).toBe(true);
  await vi.waitFor(() =>
    expect(live.packets().at(-1)).toEqual({ type: "surface_list", hostId: phone.hostId }),
  );
  live.state({ ...lease("human", "canceled"), workspaceId: undefined });
  expect(takeOver.disabled).toBe(true);
  expect(first.queryByRole("button", { name: "Release control" })).toBeNull();
  live.list();
  expect(takeOver.disabled).toBe(false);
  fireEvent.click(takeOver);
  live.state({ ...lease("human", "new"), workspaceId: undefined });
  expect(first.getByRole<HTMLButtonElement>("button", { name: "Release control" }).disabled).toBe(
    false,
  );
});

it("revokes immediately, including when a pointer gesture and an old state are in flight", async () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  pointer("pointerdown", stage, 100, 200, 1);
  fireEvent.click(button("Revoke control now"));
  expect(live.packets().at(-1)).toEqual({
    type: "surface_lease_revoke",
    ...target,
    reason: "emergency-stop",
  });
  live.state(human);
  pointer("pointerup", stage, 100, 200, 1);
  fireEvent.keyDown(stage, { key: "x" });
  expect(screen.getByText("View only")).toBeTruthy();
  expect(screen.queryByRole("timer")).toBeNull();
  expect(live.inputs()).toEqual([]);
  live.state();
  await vi.waitFor(() =>
    expect(live.packets().at(-1)).toEqual({ type: "surface_list", hostId: phone.hostId }),
  );
  live.list();
  expect(button("Take control").disabled).toBe(false);
});

it("can revoke the current controller over Center before a peer tier is selected", () => {
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  const transport = createSurfaceTransport({
    center: {
      send,
      connected: () => true,
      disconnect: vi.fn(),
      request: () => true,
      subscribe: () => () => {},
    },
    connectPeer: () => new Promise(() => {}),
  });
  render(
    <LiveViewport
      surface={{ ...phone, controlMode: "ai" }}
      transport={transport}
      canControl
      defaultOpen
    />,
  );
  expect(button("Take control").disabled).toBe(true);
  expect(button("Revoke control now").disabled).toBe(false);
  fireEvent.click(button("Revoke control now"));
  expect(send.mock.calls).toEqual([
    [{ type: "surface_lease_revoke", ...target, reason: "emergency-stop" }],
  ]);
});

it.each(["server", "direct"] as const)(
  "only releases an unscoped Android takeover on a remote %s route",
  async (tier) => {
    const live = setup(tier);
    render(<LiveViewport surface={phone} transport={live.transport} canControl defaultOpen />);
    await vi.waitFor(() => expect(button("Take control").disabled).toBe(false));
    fireEvent.click(button("Take control"));
    const human = { ...lease("human", "unscoped"), workspaceId: undefined };
    live.state(human);
    expect(screen.queryByRole("button", { name: "Return to AI" })).toBeNull();
    const before = live.packets().length;
    fireEvent.click(button("Release control"));
    expect(screen.getByText("Releasing manual control")).toBeTruthy();
    live.state(human);
    live.state();
    live.state();
    expect(button("Take control").disabled).toBe(false);
    expect(live.packets().slice(before)).toEqual([
      { type: "surface_lease_revoke", ...target, leaseId: "unscoped", reason: "hand-back" },
    ]);
  },
);

it("hands control back only after revocation is confirmed and expires an unused human lease", () => {
  vi.useFakeTimers();
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const first = lease("human", "first");
  live.state(first);
  fireEvent.click(button("Return to AI"));
  live.state(first);
  expect(live.packets().at(-1)).toMatchObject({
    type: "surface_lease_revoke",
    leaseId: "first",
    reason: "hand-back",
  });
  live.state();
  expect(live.packets().at(-1)).toMatchObject({
    type: "surface_lease_grant",
    holder: "ai",
    workspaceId,
  });
  live.state(lease("ai"));
  expect(screen.getByText("AI control")).toBeTruthy();
  fireEvent.click(button("Take control"));
  live.state(lease("human", "second", 1500));
  expect(screen.getByRole("timer").textContent).toBe("2s");
  void act(() => vi.advanceTimersByTime(1500));
  expect(screen.getByText("View only")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Return to AI" })).toBeNull();
  fireEvent.keyDown(canvas(), { key: "x" });
  expect(live.inputs()).toEqual([]);
});

it("announces TURN and Snapshot, discards the old frame and supports on-demand snapshot pulls", async () => {
  const live = setup("relay");
  const ui = render(<LiveViewport surface={phone} transport={live.transport} defaultOpen />);
  await screen.findByText("TURN relay");
  live.frame(1);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:frame-1");
  live.disconnect();
  expect(screen.getByText("Snapshot")).toBeTruthy();
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  expect(screen.queryByRole("img")).toBeNull();
  live.frame(2, "server");
  live.frame(3, "server");
  expect(revoke.mock.calls.flat()).toEqual(["blob:frame-1", "blob:frame-2"]);
  fireEvent.click(button("Get snapshot"));
  expect(live.packets().slice(-2)).toEqual([
    { type: "surface_snapshot", ...target },
    { type: "surface_snapshot", ...target },
  ]);
  ui.unmount();
  expect(revoke.mock.calls.flat()).toEqual(["blob:frame-1", "blob:frame-2", "blob:frame-3"]);
});

it("adapts desktop fallback snapshots to completed requests without queuing frames", () => {
  vi.useFakeTimers();
  const live = setup();
  const desktop: SurfaceInfo = {
    ...phone,
    id: "shared-monitor",
    kind: "desktop",
    stream: "video",
    title: "Desktop",
  };
  const ui = render(<LiveViewport surface={desktop} transport={live.transport} defaultOpen />);
  const snapshots = () => live.packets().filter(({ type }) => type === "surface_snapshot");
  expect(snapshots()).toHaveLength(1);
  live.state(undefined, desktop);
  void act(() => vi.advanceTimersByTime(400));
  expect(snapshots()).toHaveLength(1);
  live.frame(1, "server", undefined, { surface: desktop, snapshot: true });
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:frame-1");
  void act(() => vi.advanceTimersByTime(146));
  expect(snapshots()).toHaveLength(1);
  void act(() => vi.advanceTimersByTime(1));
  expect(snapshots()).toHaveLength(2);
  void act(() => vi.advanceTimersByTime(760));
  fireEvent.click(button("Get snapshot"));
  expect(snapshots()).toHaveLength(2);
  live.frame(2, "server", undefined, { surface: desktop, snapshot: true });
  void act(() => vi.advanceTimersByTime(216));
  expect(snapshots()).toHaveLength(2);
  void act(() => vi.advanceTimersByTime(1));
  expect(snapshots()).toHaveLength(3);
  ui.unmount();
});

it("releases the frame and viewing subscription when the page is hidden, then resumes viewing only", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  void act(() => window.dispatchEvent(new Event("pagehide")));
  expect(live.packets().slice(-2)).toEqual([
    { type: "surface_lease_revoke", ...target, leaseId: human.leaseId, reason: "preview-closed" },
    { type: "surface_unwatch", ...target },
  ]);
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  void act(() => window.dispatchEvent(new Event("pageshow")));
  live.state(human);
  expect(screen.queryByRole("button", { name: "Return to AI" })).toBeNull();
  expect(live.packets().filter(({ type }) => type === "surface_lease_grant")).toHaveLength(1);
});

it("uses a modal dialog when enlarged and preserves the underlying watch and focus", () => {
  const prototype = HTMLDialogElement.prototype;
  const descriptors = Object.getOwnPropertyDescriptors(prototype);
  Object.defineProperties(prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  const outerEscape = vi.fn();
  const inspectorGuard = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !document.querySelector(".wb-root :is([role='dialog'], .dialog-overlay)")
    ) {
      event.preventDefault();
      outerEscape();
    }
  };
  window.addEventListener("keydown", inspectorGuard);
  try {
    const live = setup();
    render(
      <div className="wb-root">
        <LiveViewport
          surface={phone}
          transport={live.transport}
          defaultOpen
          canControl
          workspaceId={workspaceId}
        />
      </div>,
    );
    fireEvent.click(button("Take control"));
    live.state(lease("human"));
    fireEvent.click(button("Remote text"));
    const input = () => screen.getByRole<HTMLInputElement>("textbox");
    fireEvent.change(input(), { target: { value: "draft" } });
    fireEvent.click(button("Zoom"));
    const dialog = screen.getByRole("dialog", { name: "Android" });
    expect(input().value).toBe("draft");
    expect(fireEvent.keyDown(dialog, { key: "Escape" })).toBe(true);
    expect(outerEscape).not.toHaveBeenCalled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button("Zoom"));
    expect(input().value).toBe("draft");
    live.state();
    fireEvent.click(button("Take control"));
    live.state(lease("human", "fresh"));
    expect(input().value).toBe("");
    expect(
      live.packets().filter(({ type }) => type === "surface_watch" || type === "surface_unwatch"),
    ).toEqual([{ type: "surface_watch", requestId: anyWatchId, ...target, tier: "server" }]);
  } finally {
    window.removeEventListener("keydown", inspectorGuard);
    for (const key of ["showModal", "close"]) {
      if (descriptors[key]) Object.defineProperty(prototype, key, descriptors[key]);
      else Reflect.deleteProperty(prototype, key);
    }
  }
});

it.each([false, true])(
  "cancels a shared handoff before emergency revoke (different factory %s)",
  (separate) => {
    const live = setup();
    const { first, second } = pair(
      live,
      workspaceId,
      separate ? live.anotherTransport() : live.transport,
    );
    fireEvent.click(first.getByRole("button", { name: "Take control" }));
    live.state(lease("human"));
    fireEvent.click(first.getByRole("button", { name: "Return to AI" }));
    fireEvent.click(second.getByRole("button", { name: "Revoke control now" }));
    live.state();
    expect(
      live
        .packets()
        .filter((packet) => packet.type === "surface_lease_grant" && packet.holder === "ai"),
    ).toEqual([]);
  },
);

it("rejects a late human confirmation after a second viewport stops the surface", () => {
  const live = setup();
  const { first, second } = pair(live);
  fireEvent.click(first.getByRole("button", { name: "Take control" }));
  fireEvent.click(second.getByRole("button", { name: "Revoke control now" }));
  live.state(lease("human"));
  fireEvent.keyDown(first.getByRole("group", { name: "Android screen" }), { key: "x" });
  expect(live.inputs()).toEqual([]);
  expect(first.queryByRole("button", { name: "Return to AI" })).toBeNull();
});

it("synchronously locks the owning viewport before writing the emergency command", () => {
  const live = setup();
  const { first, second } = pair(live);
  fireEvent.click(first.getByRole("button", { name: "Take control" }));
  live.state(lease("human"));
  const stage = first.getByRole("group", { name: "Android screen" });
  live.send.mockImplementationOnce((packet) => {
    expect(packet.type).toBe("surface_lease_revoke");
    fireEvent.keyDown(stage, { key: "x" });
    return true;
  });
  fireEvent.click(second.getByRole("button", { name: "Revoke control now" }));
  expect(live.inputs()).toEqual([]);
});

it("assigns one human confirmation to one viewport when both request the same workspace", () => {
  const live = setup();
  const { first, second } = pair(live);
  fireEvent.click(first.getByRole("button", { name: "Take control" }));
  fireEvent.click(second.getByRole("button", { name: "Take control" }));
  live.state(lease("human"));
  fireEvent.keyDown(first.getByRole("group", { name: "Android screen" }), { key: "a" });
  fireEvent.keyDown(second.getByRole("group", { name: "Android screen" }), { key: "b" });
  expect(live.inputs().map(({ input }) => input)).toEqual([{ type: "text", text: "a" }]);
  expect(live.packets().filter(({ type }) => type === "surface_lease_grant")).toHaveLength(1);
});

it("keeps the owner's lease when a different workspace folds a non-owning viewport", () => {
  const live = setup();
  const { first, second } = pair(live, "other-workspace");
  fireEvent.click(first.getByRole("button", { name: "Take control" }));
  live.state(lease("human"));
  fireEvent.click(second.getByRole("button", { name: "Take control" }));
  fireEvent.click(second.getByRole("button", { name: "Close preview" }));
  fireEvent.keyDown(first.getByRole("group", { name: "Android screen" }), { key: "a" });
  expect(
    live
      .packets()
      .filter(({ type }) => type === "surface_unwatch" || type === "surface_lease_revoke"),
  ).toEqual([]);
  expect(live.inputs().map(({ input }) => input)).toEqual([{ type: "text", text: "a" }]);
});

it("unwatches and disconnects the control link when an emergency write fails on Direct", async () => {
  const live = setup("direct");
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  await screen.findByText("Direct");
  fireEvent.click(button("Take control"));
  live.state(lease("human"));
  live.send.mockReturnValueOnce(false);
  fireEvent.click(button("Revoke control now"));
  fireEvent.click(button("Close preview"));
  expect(live.packets()).toContainEqual({ type: "surface_unwatch", ...target });
  expect(live.disconnectCenter).toHaveBeenCalledOnce();
});

it("rejects coordinate input for an undecoded or damaged JPEG and releases its URL", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  live.state(lease("human"));
  live.frame(1, "server", { width: 360, height: 640 }, { mime: "image/jpeg" });
  const stage = canvas();
  tap(stage, 155, 280);
  fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
  const image = screen.getByRole<HTMLImageElement>("img");
  expect(image.naturalWidth).toBe(0);
  fireEvent.error(image);
  tap(stage, 155, 280);
  expect(live.inputs()).toEqual([]);
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  expect(screen.queryByRole("img")).toBeNull();
});

it("does not let a replaced image's decode unlock the current frame", async () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  live.state(lease("human"));
  const size = { width: 360, height: 640 };
  live.frame(1, "server", size, { mime: "image/jpeg" });
  const first = screen.getByRole<HTMLImageElement>("img");
  let finish: (() => void) | undefined;
  const decoding = new Promise<void>((resolve) => {
    finish = resolve;
  });
  Object.defineProperty(first, "decode", { value: () => decoding });
  loadImage(first, size);
  const stage = canvas();
  tap(stage, 155, 280);
  live.frame(2, "server", size, { mime: "image/jpeg" });
  await act(async () => {
    finish?.();
    await decoding;
  });
  tap(stage, 155, 280);
  expect(live.inputs()).toEqual([]);
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  loadImage(screen.getByRole<HTMLImageElement>("img"), size);
  tap(stage, 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 540, y: 960 });
});

it.each([
  { width: 1080, height: 1920 },
  { width: 720, height: 1280 },
  { width: 722, height: 1280 },
])("blocks unversioned frames on returning to a compatible $width×$height layout", (size) => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  live.state(human, { ...phone, width: 1920, height: 1080 });
  live.frame(2);
  live.state(human, { ...phone, ...size });
  tap(canvas(), 155, 280);
  expect(live.inputs()).toEqual([]);
  expect(screen.queryByRole("img")).toBeNull();
  live.frame(3);
  const stage = canvas();
  tap(stage, 155, 280);
  fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("Get snapshot"));
  live.frame(4, "server", { width: 360, height: 640 }, { snapshot: true });
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({
    type: "click",
    x: size.width / 2,
    y: size.height / 2,
  });
});

it("accepts an early frame with the next layout epoch and rejects a delayed old frame of the same size", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  const portrait = { width: 360, height: 640 };
  live.state(human, phone, 1);
  live.frame(1, "server", portrait, { geometryEpoch: 1 });
  live.state(human, { ...phone, width: 1920, height: 1080 }, 2);
  live.frame(2, "server", portrait, { geometryEpoch: 3 });
  expect(screen.queryByRole("img")).toBeNull();
  live.state(human, phone, 3);
  const image = screen.getByRole<HTMLImageElement>("img");
  loadImage(image, portrait);
  live.frame(3, "server", portrait, { geometryEpoch: 1 });
  expect(screen.getByRole("img")).toBe(image);
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 540, y: 960 });
});

it("confirms a successful emergency revoke from an idle surface that emits no state broadcast", async () => {
  const live = setup();
  render(<LiveViewport surface={phone} transport={live.transport} canControl defaultOpen />);
  fireEvent.click(button("Revoke control now"));
  await vi.waitFor(() =>
    expect(live.packets()).toContainEqual({ type: "surface_list", hostId: phone.hostId }),
  );
  live.enumeration();
  expect(button("Take control").disabled).toBe(true);
  live.list();
  expect(button("Take control").disabled).toBe(false);
});

it("keeps the Center lease sequence watermark through a peer downgrade", async () => {
  const live = setup("direct");
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  await screen.findByText("Direct");
  fireEvent.click(button("Take control"));
  const oldLease = lease("human", "old");
  live.state(oldLease, phone, undefined, 10);
  live.state(undefined, phone, undefined, 11);
  live.disconnect();
  expect(screen.getByText("Snapshot")).toBeTruthy();
  fireEvent.click(button("Take control"));
  live.state(oldLease, phone, undefined, 10);
  fireEvent.keyDown(canvas(), { key: "x" });
  expect(live.inputs()).toEqual([]);
  live.state(lease("human", "fresh"), phone, undefined, 12);
  fireEvent.keyDown(canvas(), { key: "x" });
  expect(live.inputs()).toEqual([
    {
      type: "surface_human_input",
      inputSeq: 1,
      ...target,
      leaseId: "fresh",
      input: { type: "text", text: "x" },
    },
  ]);
});

it("retries the emergency confirmation when negotiation invalidates its outstanding reply", async () => {
  const live = setup("direct", true);
  render(<LiveViewport surface={phone} transport={live.transport} canControl defaultOpen />);
  fireEvent.click(button("Revoke control now"));
  await vi.waitFor(() => expect(live.listReply()).toBeDefined());
  const oldReply = live.listReply();
  live.disconnect();
  await screen.findByText("Snapshot");
  act(() => oldReply?.({ type: "surface_list", surfaces: [phone] }));
  expect(button("Take control").disabled).toBe(true);
  await vi.waitFor(() => {
    expect(live.packets().filter((packet) => packet.type === "surface_list")).toHaveLength(2);
  });
  live.list();
  expect(button("Take control").disabled).toBe(false);
});

it("discards an older snapshot after a frame from the next layout arrives", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  const portrait = { width: 360, height: 640 };
  const landscape = { width: 640, height: 360 };
  live.state(human, phone, 1);
  live.frame(1, "server", portrait, { geometryEpoch: 1 });
  fireEvent.click(button("Get snapshot"));
  live.frame(2, "server", landscape, { geometryEpoch: 2 });
  expect(screen.queryByRole("img")).toBeNull();
  live.frame(99, "server", portrait, { geometryEpoch: 1, snapshot: true });
  expect(screen.queryByRole("img")).toBeNull();
  tap(canvas(), 155, 280);
  expect(live.inputs()).toEqual([]);

  live.state(human, { ...phone, width: 1920, height: 1080 }, 2);
  const next = screen.getByRole<HTMLImageElement>("img");
  loadImage(next, landscape);
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });
  live.frame(3, "server", landscape, { geometryEpoch: 2 });
  expect(screen.getByRole("img")).not.toBe(next);
});

it.each([
  { older: "automatic", seq: 1 },
  { older: "automatic", seq: 99 },
  { older: "manual", seq: 1 },
  { older: "manual", seq: 99 },
])(
  "buffers a future snapshot before a delayed $older snapshot with sequence $seq",
  ({ older, seq }) => {
    const live = setup();
    render(
      <LiveViewport
        surface={phone}
        transport={live.transport}
        workspaceId={workspaceId}
        canControl
        defaultOpen
      />,
    );
    fireEvent.click(button("Take control"));
    const human = lease("human");
    const portrait = { width: 360, height: 640 };
    const landscape = { width: 640, height: 360 };
    live.state(human, phone, 1);
    live.frame(older === "manual" && seq === 99 ? 50 : 0, "server", portrait, { geometryEpoch: 1 });
    const stage = canvas();
    let olderReply: ((packet: unknown) => void) | undefined;
    if (older === "manual") {
      fireEvent.click(button("Get snapshot"));
      olderReply = live.snapshotReply();
      expect(olderReply).toBeDefined();
    }
    fireEvent.click(button("Get snapshot"));
    live.frame(2, "server", landscape, { geometryEpoch: 2, snapshot: true });
    tap(stage, 155, 280);
    fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
    expect(live.inputs()).toEqual([]);

    live.frame(seq, "server", portrait, { geometryEpoch: 1, snapshot: olderReply });
    expect(screen.queryByRole("img")).toBeNull();
    tap(stage, 155, 280);
    fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
    expect(live.inputs()).toEqual([]);

    live.state(human, { ...phone, width: 1920, height: 1080 }, 2);
    const buffered = screen.getByRole<HTMLImageElement>("img");
    loadImage(buffered, landscape);
    tap(stage, 155, 280);
    expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });

    live.frame(100, "server", portrait, { geometryEpoch: 1 });
    expect(screen.getByRole("img")).toBe(buffered);
    live.frame(3, "server", landscape, { geometryEpoch: 2 });
    expect(screen.getByRole("img")).not.toBe(buffered);
  },
);

it("does not advance the frame watermark for an unversioned snapshot of a retired layout", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  const human = lease("human");
  const landscape = { width: 640, height: 360 };
  fireEvent.click(button("Take control"));
  live.state(human);
  live.frame(1);
  live.state(human, { ...phone, width: 1920, height: 1080 });
  live.frame(2, "server", landscape);
  const current = screen.getByRole("img");
  const stage = canvas();
  live.frame(99);
  tap(stage, 155, 280);
  expect(live.inputs()).toEqual([]);
  live.frame(3, "server", landscape);
  expect(screen.getByRole("img")).not.toBe(current);
  tap(stage, 155, 280);
  fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("Get snapshot"));
  live.frame(4, "server", landscape, { snapshot: true });
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });
});

it("accepts a confirmed snapshot after an ambiguous unversioned preview with a higher sequence", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  const human = lease("human");
  const portrait = { width: 360, height: 640 };
  fireEvent.click(button("Take control"));
  live.state(human);
  live.frame(1);
  live.state(human, { ...phone, width: 1920, height: 1080 });
  live.frame(2, "server", { width: 640, height: 360 });
  live.state(human);
  live.frame(300);
  const preview = screen.getByRole("img");
  tap(canvas(), 155, 280);
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("Get snapshot"));
  live.frame(3, "server", portrait, { snapshot: true });
  expect(screen.getByRole("img")).not.toBe(preview);
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 540, y: 960 });
});

it.each([
  { tier: "server", msgId: undefined, replaySeq: 1 },
  { tier: "server", msgId: "portrait", replaySeq: 1 },
  { tier: "server", msgId: "portrait", replaySeq: 100 },
  { tier: "direct", msgId: undefined, replaySeq: 1 },
  { tier: "relay", msgId: "portrait", replaySeq: 1 },
] as const)(
  "keeps the rotated image and pending frames when an old frame is replayed ($tier, $msgId, $replaySeq)",
  async ({ tier, msgId, replaySeq }) => {
    const live = setup(tier);
    render(
      <LiveViewport
        surface={phone}
        transport={live.transport}
        workspaceId={workspaceId}
        canControl
        defaultOpen
      />,
    );
    await screen.findByText({ server: "Snapshot", direct: "Direct", relay: "TURN relay" }[tier]);
    fireEvent.click(button("Take control"));
    const human = lease("human");
    const portrait = { width: 360, height: 640 };
    const landscape = { width: 640, height: 360 };
    const timestamp = Date.now();
    live.state(human);
    live.frame(1, tier, portrait, { msgId, timestamp });
    live.state(human, { ...phone, width: 1920, height: 1080 });
    live.frame(2, tier, landscape, { timestamp: timestamp + 1 });
    const current = screen.getByRole<HTMLImageElement>("img");
    if (tier === "server") {
      fireEvent.click(button("Get snapshot"));
      expect(live.snapshotReply()).toBeDefined();
    }

    live.frame(replaySeq, tier, portrait, { msgId, timestamp: timestamp + replaySeq - 1 });
    live.frame(2, tier, landscape, { timestamp: timestamp + 1 });
    expect(screen.queryByRole("img")).toBe(current);
    expect(revoke).not.toHaveBeenCalledWith(current.getAttribute("src"));
    tap(canvas(), 155, 280);
    expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });

    live.frame(3, tier, landscape, { timestamp: timestamp + 2, snapshot: tier === "server" });
    expect(screen.getByRole("img")).not.toBe(current);
  },
);

it("keeps the confirmed image when a previously discarded frame is replayed", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  const human = lease("human");
  const portrait = { width: 360, height: 640 };
  const landscape = { width: 640, height: 360 };
  const timestamp = Date.now();
  const discarded = { msgId: "late-portrait", timestamp: timestamp + 3 };
  live.state(human);
  live.frame(1, "server", portrait, { timestamp });
  live.state(human, { ...phone, width: 1920, height: 1080 });
  live.frame(2, "server", landscape, { timestamp: timestamp + 1 });

  live.frame(99, "server", portrait, discarded);
  expect(screen.queryByRole("img")).toBeNull();
  tap(canvas(), 155, 280);
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("Get snapshot"));
  live.frame(3, "server", landscape, { timestamp: timestamp + 2, snapshot: true });
  const confirmed = screen.getByRole<HTMLImageElement>("img");

  fireEvent.click(button("Get snapshot"));
  live.frame(99, "server", portrait, discarded);
  expect(screen.queryByRole("img")).toBe(confirmed);
  expect(revoke).not.toHaveBeenCalledWith(confirmed.getAttribute("src"));
  live.frame(4, "server", landscape, { timestamp: timestamp + 4, snapshot: true });
  expect(screen.getByRole("img")).not.toBe(confirmed);
  tap(canvas(), 155, 280);
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "click", x: 960, y: 540 });
});

it("keeps local pan, pinch and pixel inspection out of the owned remote input stream", () => {
  const live = setup();
  render(
    <LiveViewport
      surface={phone}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  live.frame(1);
  fireEvent.click(button("Take control"));
  live.state(lease("human", "granted"));
  const stage = screen.getByRole("group", { name: "Android screen" });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(-120, -320, 540, 960));
  const points = () => live.inputs().map(({ input }) => input);
  fireEvent.click(button("Pan"));
  tap(stage, 150, 160);
  fireEvent.wheel(stage, { clientX: 150, clientY: 160, deltaY: 24 });
  fireEvent.click(button("Pan"));
  pointer("pointerdown", stage, 100, 100, 1);
  const secondary = new MouseEvent("pointerdown", {
    bubbles: true,
    clientX: 140,
    clientY: 160,
    button: 0,
  });
  Object.defineProperties(secondary, {
    pointerId: { value: 2 },
    isPrimary: { value: false },
    pointerType: { value: "touch" },
  });
  fireEvent(stage, secondary);
  pointer("pointerup", stage, 100, 100, 1);
  pointer("pointerup", stage, 140, 160, 2);
  expect(points()).toEqual([]);
  fireEvent.click(button("Display tools"));
  fireEvent.click(button("Inspect pixels"));
  pointer("pointermove", stage, 150, 160, 1);
  tap(stage, 150, 160);
  expect(screen.getByText(/540.*960/)).toBeTruthy();
  expect(points()).toEqual([]);
  fireEvent.click(button("Display tools"));
  fireEvent.click(button("Inspect pixels"));
  tap(stage, 150, 160);
  expect(points()).toEqual([{ type: "click", button: "left", x: 540, y: 960 }]);
});

it.each(["pan", "inspect"] as const)(
  "preserves local %s across frame geometry changes under one control lease",
  (tool) => {
    const { result, rerender } = renderHook(
      ({ width, lease }) => useSurfaceZoom({ width, height: (width * 9) / 16 }, lease, false),
      { initialProps: { width: 640, lease: "same" } },
    );
    act(() => result.current.toggle(tool));
    rerender({ width: 1280, lease: "same" });
    expect(result.current.tool).toBe(tool);
    rerender({ width: 1280, lease: "other" });
    expect(result.current.tool).toBe("input");
  },
);

it("emits live down/move/up events when liveDrag is enabled and releases on cancel", () => {
  const live = setup();
  const dragSurface = { ...phone, liveDrag: true as const };
  render(
    <LiveViewport
      surface={dragSurface}
      transport={live.transport}
      workspaceId={workspaceId}
      canControl
      defaultOpen
    />,
  );
  fireEvent.click(button("Take control"));
  live.state(lease("human", "granted"), dragSurface);
  live.frame(1);
  const stage = canvas();
  pointer("pointerdown", stage, 87.5, 400, 1);
  pointer("pointermove", stage, 87.5, 300, 1);
  pointer("pointermove", stage, 87.5, 200, 1);
  pointer("pointerup", stage, 87.5, 160, 1);
  const events = live.inputs().map(({ input }) => input);
  expect(events[0]).toMatchObject({ type: "down", button: "left", x: 270 });
  expect(events.slice(1, -1).every((item) => item.type === "move")).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: "up", button: "left", x: 270, y: 480 });

  pointer("pointerdown", stage, 87.5, 400, 2);
  pointer("pointermove", stage, 87.5, 320, 2);
  fireEvent.pointerCancel(stage, { pointerId: 2, clientX: 87.5, clientY: 320 });
  expect(live.inputs().at(-1)?.input).toMatchObject({ type: "up", button: "left" });
});
