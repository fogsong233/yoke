import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

function setup(tier: SurfaceRouteTier = "server") {
  let receive: ((packet: unknown) => void) | undefined;
  let receivePeer: ((packet: unknown) => void) | undefined;
  let peerLost: (() => void) | undefined;
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  const center: SurfaceCenter = {
    connected: () => true,
    send,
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
          receivePeer = listener;
          peerLost = disconnected;
          return Promise.resolve({
            route: tier,
            close: () => {
              receivePeer = undefined;
            },
          });
        };
  const transport = createSurfaceTransport({ center, connectPeer, localNode: null });
  const packets = () => send.mock.calls.map(([packet]) => packet);
  const state = (lease?: SurfaceLease, surface = phone) =>
    act(() =>
      receive?.({
        type: "surface_state",
        surface: { ...surface, lease, controlMode: lease?.holder ?? surface.controlMode },
      }),
    );
  return {
    transport,
    packets,
    state,
    list: (surface = phone) => act(() => receive?.({ type: "surface_list", surfaces: [surface] })),
    disconnect: () => act(() => peerLost?.()),
    inputs: () =>
      packets().filter(
        (packet): packet is Extract<SurfaceRequest, { type: "surface_human_input" }> =>
          packet.type === "surface_human_input",
      ),
    frame: (seq: number, activeTier = tier, size = { width: 360, height: 640 }) =>
      act(() => {
        const packet = {
          type: "surface_frame",
          hostId: phone.hostId,
          meta: {
            surfaceId: phone.id,
            seq,
            timestamp: Date.now(),
            mime: "image/webp",
            ...size,
            tier: activeTier,
            bytes: 3,
          },
          data: "KBUK",
        };
        (activeTier === "server" ? receive : receivePeer)?.(packet);
      }),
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

function canvas() {
  const element = screen.getByRole("group", { name: "Android画面" });
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 270, 480));
  return element;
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
  expect(button("打开预览").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button("打开预览"));
  expect(live.packets()).toEqual([
    { type: "surface_watch", ...target, tier: "server" },
    { type: "surface_snapshot", ...target },
  ]);
  expect(screen.getByText("只读观看")).toBeTruthy();
  live.frame(1);
  const stage = canvas();
  tap(stage, 50, 120);
  fireEvent.keyDown(stage, { key: "x", code: "KeyX" });
  live.state(lease("ai"));
  expect(screen.getByText("AI 控制中")).toBeTruthy();
  expect(screen.getByRole("timer", { name: "剩余租约" }).textContent).toBe("60 秒");
  tap(stage, 50, 120);
  expect(live.inputs()).toEqual([]);
  fireEvent.click(button("收起预览"));
  expect(live.packets().at(-1)).toEqual({ type: "surface_unwatch", ...target });
  live.frame(2);
  expect(urlOf).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  ui.unmount();
  expect(live.packets().filter((packet) => packet.type === "surface_unwatch")).toHaveLength(1);
});

it("shows a normalized highlight and tap in original coordinates before the first Android frame", () => {
  const live = setup();
  const { container } = render(
    <LiveViewport surface={phone} transport={live.transport} defaultOpen />,
  );
  live.overlay(1, {
    action: "tap",
    label: "打开设置",
    rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.125 },
    point: { x: 0.5, y: 0.25 },
  });
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("打开设置")).toBeTruthy();
  expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 1080 1920");
  expect(container.querySelector("rect")?.getAttribute("x")).toBe("270");
  expect(container.querySelector("rect")?.getAttribute("height")).toBe("240");
  expect(container.querySelector("circle")?.getAttribute("cx")).toBe("540");
  expect(container.querySelector("circle")?.getAttribute("cy")).toBe("480");
  live.overlay(2, {
    action: "swipe",
    label: "滑动",
    point: { x: 540, y: 1440 },
    endPoint: { x: 540, y: 480 },
  });
  expect(container.querySelector("line")?.getAttribute("y1")).toBe("1440");
  expect(container.querySelector("line")?.getAttribute("y2")).toBe("480");
  expect(container.querySelector("line")?.getAttribute("marker-end")).toMatch(/^url\(#/);
  expect(screen.queryByText("打开设置")).toBeNull();
  live.overlay(3, { action: "tap", label: "Near the origin", point: { x: 1, y: 1 } });
  expect(container.querySelector("circle")?.getAttribute("cx")).toBe("1");
  expect(container.querySelector("circle")?.getAttribute("cy")).toBe("1");
  live.overlay(4, { action: "tap", label: "Normalized edge", point: { x: 1, y: 0 } }, "normalized");
  expect(container.querySelector("circle")?.getAttribute("cx")).toBe("1080");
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
  fireEvent.click(button("接管"));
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
  expect(screen.getByText("人工接管中")).toBeTruthy();
  expect(stage.tabIndex).toBe(0);
  tap(stage, 155, 280);
  pointer("pointerdown", stage, 87.5, 400, 2);
  pointer("pointermove", stage, 87.5, 160, 2);
  pointer("pointerup", stage, 87.5, 160, 2);
  fireEvent.wheel(stage, { clientX: 155, clientY: 280, deltaY: 120 });
  fireEvent.keyDown(stage, { key: "é", code: "KeyE" });
  fireEvent.keyDown(stage, { key: "Enter", code: "Enter" });
  fireEvent.keyDown(stage, { key: "Tab", code: "Tab" });
  fireEvent.click(button("返回"));
  fireEvent.click(button("主页"));
  fireEvent.change(screen.getByRole("textbox", { name: "远程文字" }), {
    target: { value: "测试" },
  });
  fireEvent.click(button("发送"));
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

it("does not send a pointer at a caption or a stale portrait frame after rotation", () => {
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
  fireEvent.click(button("接管"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  live.overlay(2, { action: "tap", label: "字幕", point: { x: 40, y: 320 } });
  tap(screen.getByText("字幕"), 155, 200);
  expect(stage.contains(screen.getByText("字幕"))).toBe(false);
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
  fireEvent.click(button("接管"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  live.frame(2, "server", { width: 640, height: 360 });
  expect(screen.queryByRole("img")).toBeNull();
  tap(stage, 155, 280);
  expect(live.inputs()).toHaveLength(0);
  live.state(human, { ...phone, width: 1920, height: 1080 });
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:frame-2");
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
  fireEvent.click(button("接管"));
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
  fireEvent.click(first.getByRole("button", { name: "接管" }));
  expect(live.packets().at(-1)?.type).toBe("surface_lease_grant");
  fireEvent.click(first.getByRole("button", { name: "收起预览" }));
  expect(live.packets().slice(-3)).toEqual([
    { type: "surface_unwatch", ...target },
    { type: "surface_watch", ...target, tier: "server" },
    { type: "surface_snapshot", ...target },
  ]);
  live.frame(1);
  expect(second.getByRole("img")).toBeTruthy();
  expect(first.queryByRole("img")).toBeNull();

  fireEvent.click(first.getByRole("button", { name: "打开预览" }));
  const takeOver = first.getByRole<HTMLButtonElement>("button", { name: "接管" });
  expect(takeOver.disabled).toBe(true);
  await vi.waitFor(() =>
    expect(live.packets().at(-1)).toEqual({ type: "surface_list", hostId: phone.hostId }),
  );
  live.state({ ...lease("human", "canceled"), workspaceId: undefined });
  expect(takeOver.disabled).toBe(true);
  expect(first.getByRole<HTMLButtonElement>("button", { name: "交回 AI" }).disabled).toBe(true);
  live.list();
  expect(takeOver.disabled).toBe(false);
  fireEvent.click(takeOver);
  live.state({ ...lease("human", "new"), workspaceId: undefined });
  expect(first.getByRole<HTMLButtonElement>("button", { name: "交回 AI" }).disabled).toBe(false);
});

it("revokes immediately, including when a pointer gesture and an old state are in flight", () => {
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
  fireEvent.click(button("接管"));
  const human = lease("human");
  live.state(human);
  live.frame(1);
  const stage = canvas();
  pointer("pointerdown", stage, 100, 200, 1);
  fireEvent.click(button("急停撤权"));
  expect(live.packets().at(-1)).toEqual({
    type: "surface_lease_revoke",
    ...target,
    reason: "emergency-stop",
  });
  live.state(human);
  pointer("pointerup", stage, 100, 200, 1);
  fireEvent.keyDown(stage, { key: "x" });
  expect(screen.getByText("只读观看")).toBeTruthy();
  expect(screen.queryByRole("timer")).toBeNull();
  expect(live.inputs()).toEqual([]);
  live.state();
  expect(button("接管").disabled).toBe(false);
});

it("can revoke the current controller over Center before a peer tier is selected", () => {
  const send = vi.fn<SurfaceCenter["send"]>(() => true);
  const transport = createSurfaceTransport({
    center: { send, connected: () => true, subscribe: () => () => {} },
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
  expect(button("接管").disabled).toBe(true);
  expect(button("急停撤权").disabled).toBe(false);
  fireEvent.click(button("急停撤权"));
  expect(send.mock.calls).toEqual([
    [{ type: "surface_lease_revoke", ...target, reason: "emergency-stop" }],
  ]);
});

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
  fireEvent.click(button("接管"));
  const first = lease("human", "first");
  live.state(first);
  fireEvent.click(button("交回 AI"));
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
  expect(screen.getByText("AI 控制中")).toBeTruthy();
  fireEvent.click(button("接管"));
  live.state(lease("human", "second", 1500));
  expect(screen.getByRole("timer").textContent).toBe("2 秒");
  void act(() => vi.advanceTimersByTime(1500));
  expect(screen.getByText("只读观看")).toBeTruthy();
  expect(button("交回 AI").disabled).toBe(true);
  fireEvent.keyDown(canvas(), { key: "x" });
  expect(live.inputs()).toEqual([]);
});

it("announces TURN and Snapshot, discards the old frame and supports on-demand snapshot pulls", async () => {
  const live = setup("relay");
  const ui = render(<LiveViewport surface={phone} transport={live.transport} defaultOpen />);
  await screen.findByText("TURN 省流");
  live.frame(1);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:frame-1");
  live.disconnect();
  expect(screen.getByText("Snapshot")).toBeTruthy();
  expect(revoke).toHaveBeenCalledWith("blob:frame-1");
  expect(screen.queryByRole("img")).toBeNull();
  live.frame(2, "server");
  live.frame(3, "server");
  expect(revoke.mock.calls.flat()).toEqual(["blob:frame-1", "blob:frame-2"]);
  fireEvent.click(button("获取快照"));
  expect(live.packets().slice(-2)).toEqual([
    { type: "surface_snapshot", ...target },
    { type: "surface_snapshot", ...target },
  ]);
  ui.unmount();
  expect(revoke.mock.calls.flat()).toEqual(["blob:frame-1", "blob:frame-2", "blob:frame-3"]);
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
  fireEvent.click(button("接管"));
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
  expect(button("交回 AI").disabled).toBe(true);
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
        <LiveViewport surface={phone} transport={live.transport} defaultOpen />
      </div>,
    );
    fireEvent.click(button("放大"));
    const dialog = screen.getByRole("dialog", { name: "Android" });
    expect(fireEvent.keyDown(dialog, { key: "Escape" })).toBe(true);
    expect(outerEscape).not.toHaveBeenCalled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button("放大"));
    expect(
      live.packets().filter(({ type }) => type === "surface_watch" || type === "surface_unwatch"),
    ).toEqual([{ type: "surface_watch", ...target, tier: "server" }]);
  } finally {
    window.removeEventListener("keydown", inspectorGuard);
    for (const key of ["showModal", "close"]) {
      if (descriptors[key]) Object.defineProperty(prototype, key, descriptors[key]);
      else Reflect.deleteProperty(prototype, key);
    }
  }
});
