import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { surfaceCaptureProfiles, type SurfaceLease } from "yoke-wire/protocol/surface";
import { desktopAction, DesktopDriver } from "../../src/desktop/driver";
import { fitStreamDimensions } from "../../src/desktop/video";
import { ProcessDesktop, type NativeReply, type NativeRequest } from "../../src/desktop/native";
import { SurfaceManager, type SurfaceActionContext } from "../../src/surface/manager";

const size = { width: 1920, height: 1080 };
const element = { name: "OK", role: "Button", x: 200, y: 300, width: 40, height: 20 };
const jpeg = Buffer.from([255, 216, 0, 13, 10, 255, 217]);
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllEnvs();
});

function fixture(
  hook?: (request: NativeRequest) => Promise<void> | void,
  { pointerModifiers = true }: { pointerModifiers?: boolean } = {},
) {
  const sent: NativeRequest[] = [];
  const lifetime = new AbortController();
  const onEmergencyStop = vi.fn();
  let disconnected: (emergency: boolean) => void = () => {};
  const close = vi.fn(() => {
    disconnected(false);
    return Promise.resolve();
  });
  const start = (listener: (emergency: boolean) => void) => {
    disconnected = listener;
    return {
      async exchange(command: NativeRequest): Promise<NativeReply> {
        sent.push(command);
        await hook?.(command);
        if (command.op === "video") return { header: { sdp: "v=0\r\n" }, data: Buffer.alloc(0) };
        if (command.op === "capture")
          return {
            header: { width: 640, height: 360, ...(command.semantics && { elements: [element] }) },
            data: jpeg,
          };
        return {
          header:
            command.op === "size"
              ? { ...size, ...(pointerModifiers && { pointerModifiers: true }) }
              : {},
          data: Buffer.alloc(0),
        };
      },
      close,
    };
  };
  return {
    open: async () => {
      const driver = await DesktopDriver.open({ signal: lifetime.signal, onEmergencyStop }, start);
      cleanup.push(() => driver.close());
      return driver;
    },
    close,
    lifetime,
    sent,
    onEmergencyStop,
    stop: () => disconnected(true),
  };
}

function operation(controller = new AbortController()) {
  return {
    signal: controller.signal,
    check: () => controller.signal.throwIfAborted(),
    overlay: vi.fn(),
  } satisfies SurfaceActionContext;
}

describe("DesktopDriver", () => {
  const offer = {
    route: "direct" as const,
    servers: [],
    width: 640,
    height: 360,
    fps: 15,
    sdp: "v=0\r\n",
  };

  it("revokes only the affected viewer even while a snapshot is blocked", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture((req) => (req.op === "capture" ? held : undefined));
    const driver = await f.open();
    const first = new AbortController();
    const other = new AbortController();
    await driver.negotiate(1, offer, first.signal);
    await driver.negotiate(2, offer, other.signal);
    const snapshot = driver.snapshot(operation());
    try {
      await vi.waitFor(() => expect(f.sent.at(-1)?.op).toBe("capture"));
      first.abort();
      expect(f.sent.at(-1)).toEqual({ op: "unwatch", viewer: 1 });
      expect(f.close).not.toHaveBeenCalled();
      expect(other.signal.aborted).toBe(false);
    } finally {
      release();
    }
    await snapshot;
    other.abort();
    expect(f.sent.filter((command) => command.op === "unwatch")).toEqual([
      { op: "unwatch", viewer: 1 },
      { op: "unwatch", viewer: 2 },
    ]);
  });

  it("delivers human input without waiting for an in-flight snapshot", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture((req) => (req.op === "capture" ? held : undefined));
    const driver = await f.open();
    const snapshot = driver.captureFrame(
      surfaceCaptureProfiles.server,
      new AbortController().signal,
    );
    try {
      await vi.waitFor(() => expect(f.sent.at(-1)?.op).toBe("capture"));
      await driver.humanInput({ type: "move", x: 100, y: 200 }, operation());
      expect(f.sent.at(-1)).toEqual({ op: "move", x: 100, y: 200 });
    } finally {
      release();
    }
    await snapshot;
  });

  it("retires the native desktop when a viewer cancellation cannot be acknowledged", async () => {
    const f = fixture((req) => {
      if (req.op === "unwatch") throw Error("helper failed");
    });
    const driver = await f.open();
    const viewer = new AbortController();
    await driver.negotiate(1, offer, viewer.signal);
    viewer.abort();
    await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
    await expect(driver.snapshot(operation())).rejects.toThrow("disconnected");
  });

  it("cancels a failed negotiation exactly once", async () => {
    const f = fixture((req) => {
      if (req.op === "video") throw Error("negotiation failed");
    });
    const driver = await f.open();
    const viewer = new AbortController();
    await expect(driver.negotiate(1, offer, viewer.signal)).rejects.toThrow("negotiation failed");
    viewer.abort();
    expect(f.sent.filter((command) => command.op === "unwatch")).toEqual([
      { op: "unwatch", viewer: 1 },
    ]);
  });

  it("observes foreground controls in physical screen coordinates and strips semantics from preview", async () => {
    const { open, sent } = fixture();
    const driver = await open();
    expect(driver.size).toEqual(size);
    const snapshot = await driver.snapshot(operation());
    expect(snapshot).toEqual({
      width: 640,
      height: 360,
      sourceSize: size,
      mime: "image/jpeg",
      data: jpeg,
      elements: [element],
    });
    const preview = await driver.captureFrame(surfaceCaptureProfiles.relay, operation().signal);
    expect(preview.elements).toBeUndefined();
    expect(sent[1]).toMatchObject({ op: "capture", semantics: true });
    expect(sent[2]).toMatchObject({ op: "capture", semantics: false, maxWidth: 640 });
  });

  it("sends a single poster, with no continuous frames crossing the JS boundary", async () => {
    const f = fixture();
    const driver = await f.open();
    const deliver = vi.fn();
    await driver.startScreencast(surfaceCaptureProfiles.direct, deliver, operation().signal);
    expect(deliver).toHaveBeenCalledOnce();
    expect(f.sent.map((item) => item.op)).toEqual(["size", "capture"]);
  });

  it("rejects invalid coordinates and URL actions before injecting input", async () => {
    const { open, sent } = fixture();
    const driver = await open();
    const nav = { type: "navigate", url: "https://example.org/" } as const;
    expect(desktopAction.safeParse(nav).success).toBe(false);
    for (const value of [
      { type: "click", x: size.width, y: 40 },
      { type: "move", x: 1, y: -1 },
      { type: "swipe", x1: 1, y1: 1, x2: 0, y2: size.height },
      { type: "text", text: "a\0b" },
      nav,
    ] as const) {
      await expect(driver.execute(value, operation())).rejects.toThrow();
      await expect(driver.humanInput(value, operation())).rejects.toThrow();
    }
    expect(sent).toEqual([{ op: "size" }]);
  });

  it("normalizes clicks, keyboard shortcuts, wheel events and Unicode without leaking text in overlays", async () => {
    const { open, sent } = fixture();
    const driver = await open();
    const op = operation();
    await driver.humanInput({ type: "click", x: 2.9, y: 3.1, button: "right" }, op);
    await driver.humanInput(
      { type: "click", x: 4, y: 5, button: "left", modifiers: ["Control", "Control"] },
      op,
    );
    await driver.humanInput({ type: "key", key: "x", modifiers: ["Control", "Control"] }, op);
    await driver.humanInput({ type: "nav", action: "back" }, op);
    await driver.humanInput(
      { type: "scroll", x: 5, y: 6, deltaX: 9, deltaY: -100, modifiers: ["Control"] },
      op,
    );
    await driver.execute({ type: "text", text: "abcdefghijklmn😀z\r\n漢字" }, op);
    expect(sent.slice(1)).toEqual([
      { op: "click", x: 2, y: 3, button: "right" },
      { op: "click", x: 4, y: 5, button: "left", modifiers: ["Control"] },
      { op: "key", key: "x", modifiers: ["Control"] },
      { op: "key", key: "ArrowLeft", modifiers: ["Alt"] },
      { op: "scroll", x: 5, y: 6, dx: 9, dy: -100, modifiers: ["Control"] },
      { op: "text", text: "abcdefghijklmn😀z" },
      { op: "text", text: "\n漢字" },
    ]);
    expect(op.overlay).toHaveBeenCalledExactlyOnceWith({ action: "type", label: "Type text" });
  });

  it("omits pointer modifiers when talking to an older native helper without capability", async () => {
    const { open, sent } = fixture(undefined, { pointerModifiers: false });
    const driver = await open();
    const op = operation();
    await driver.humanInput(
      { type: "click", x: 4, y: 5, button: "left", modifiers: ["Control"] },
      op,
    );
    await driver.humanInput(
      { type: "scroll", x: 5, y: 6, deltaX: 0, deltaY: -100, modifiers: ["Control"] },
      op,
    );
    expect(sent.slice(1)).toEqual([
      { op: "click", x: 4, y: 5, button: "left" },
      { op: "scroll", x: 5, y: 6, dx: 0, dy: -100 },
    ]);
  });

  it("caps 4K desktop stream dimensions by route while preserving aspect ratio and even edges", () => {
    expect(fitStreamDimensions(3840, 2160, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(fitStreamDimensions(3840, 2160, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fitStreamDimensions(1920, 1080, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(fitStreamDimensions(3200, 2000, 1920)).toEqual({ width: 1920, height: 1200 });
    expect(fitStreamDimensions(1080, 2400, 1920)).toEqual({ width: 864, height: 1920 });
    expect(fitStreamDimensions(1281, 721, 1920)).toEqual({ width: 1280, height: 720 });
  });

  it("rechecks the grant after waiting behind a slow capture", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { open, sent } = fixture((req) => (req.op === "capture" ? held : undefined));
    const driver = await open();
    const ctr = new AbortController();
    const capture = driver.snapshot(operation());
    const press = driver.execute({ type: "key", key: "Enter" }, operation(ctr));
    await vi.waitFor(() => expect(sent.at(-1)?.op).toBe("capture"));
    ctr.abort();
    release();
    await capture;
    await expect(press).rejects.toThrow();
    expect(sent.map((item) => item.op)).toEqual(["size", "capture"]);
  });

  it("always releases the button when a real SurfaceManager lease is revoked during a drag", async () => {
    const { open, sent } = fixture();
    const driver = await open();
    const target = { hostId: "node", surfaceId: "desktop:primary" };
    const manager = new SurfaceManager(
      {
        id: target.surfaceId,
        hostId: target.hostId,
        kind: "desktop",
        title: "Desktop",
        available: true,
        ...size,
      },
      driver,
      { frame() {}, overlay() {} },
    );
    const control = manager.connect();
    const now = Date.now();
    const lease: SurfaceLease = {
      leaseId: "ai1",
      holder: "ai",
      grantedAt: now,
      expiresAt: now + 10_000,
    };
    await control.handle({
      type: "surface_lease_grant",
      ...target,
      lease,
      holder: lease.holder,
      ttlMs: 10_000,
    });
    const dragging = manager.executeAi(lease.leaseId, {
      type: "swipe",
      x1: 1,
      y1: 2,
      x2: 90,
      y2: 100,
      durationMs: 1500,
    });
    await vi.waitFor(() => expect(sent.some((item) => item.op === "down")).toBe(true));
    await control.handle({
      type: "surface_lease_revoke",
      ...target,
      leaseId: lease.leaseId,
      reason: "takeover",
    });
    await expect(dragging).rejects.toThrow();
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ op: "up" }));
    expect(sent.filter((item) => item.op === "up")).toHaveLength(1);
    manager.close();
  });

  it("supports live down/move/up drag and releases the button on lease revoke", async () => {
    const { open, sent } = fixture();
    const driver = await open();
    const target = { hostId: "node", surfaceId: "desktop:primary" };
    const manager = new SurfaceManager(
      {
        id: target.surfaceId,
        hostId: target.hostId,
        kind: "desktop",
        title: "Desktop",
        available: true,
        liveDrag: true,
        ...size,
      },
      driver,
      { frame() {}, overlay() {} },
    );
    const control = manager.connect();
    const now = Date.now();
    const lease: SurfaceLease = {
      leaseId: "human-drag",
      holder: "human",
      grantedAt: now,
      expiresAt: now + 10_000,
    };
    await control.handle({
      type: "surface_lease_grant",
      ...target,
      lease,
      holder: lease.holder,
      ttlMs: 10_000,
    });
    await control.handle({
      type: "surface_human_input",
      ...target,
      leaseId: lease.leaseId,
      inputSeq: 1,
      input: { type: "down", x: 10, y: 20, button: "right", modifiers: ["Shift"] },
    });
    await control.handle({
      type: "surface_human_input",
      ...target,
      leaseId: lease.leaseId,
      inputSeq: 2,
      input: { type: "move", x: 50, y: 60 },
    });
    await control.handle({
      type: "surface_human_input",
      ...target,
      leaseId: lease.leaseId,
      inputSeq: 3,
      input: { type: "up", x: 70, y: 80, button: "right" },
    });
    expect(sent.slice(1)).toEqual([
      { op: "down", x: 10, y: 20, button: "right", modifiers: ["Shift"] },
      { op: "move", x: 50, y: 60 },
      { op: "move", x: 70, y: 80 },
      { op: "up" },
    ]);

    // Revoking a lease while a pointer button is held down must automatically emit op: "up".
    await control.handle({
      type: "surface_human_input",
      ...target,
      leaseId: lease.leaseId,
      inputSeq: 4,
      input: { type: "down", x: 15, y: 25 },
    });
    await control.handle({
      type: "surface_lease_revoke",
      ...target,
      leaseId: lease.leaseId,
      reason: "ended",
    });
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ op: "up" }));
    expect(sent.slice(5)).toEqual([{ op: "down", x: 15, y: 25 }, { op: "up" }]);
    manager.close();
  });

  it("abandons text chunks and queued operations after emergency stop", async () => {
    const f = fixture((item) => {
      if (item.op === "text") f.stop();
    });
    const driver = await f.open();
    const disconnected = vi.fn();
    driver.onDisconnect(disconnected);
    const first = driver.execute({ type: "text", text: "x".repeat(100) }, operation());
    const next = driver.humanInput({ type: "click", x: 5, y: 6 }, operation());
    await Promise.all([expect(first).rejects.toThrow(), expect(next).rejects.toThrow()]);
    expect(f.sent.map((item) => item.op)).toEqual(["size", "text"]);
    expect(f.onEmergencyStop).toHaveBeenCalledOnce();
    expect(disconnected).toHaveBeenCalledOnce();
    await driver.close();
    expect(disconnected).toHaveBeenCalledOnce();
  });

  it("stops capturing immediately on unwatch, but keeps an active agent independent of the viewer", async () => {
    const f = fixture();
    const driver = await f.open();
    const viewer = new AbortController();
    const publish = vi.fn(() => viewer.abort());
    await driver.startScreencast(surfaceCaptureProfiles.direct, publish, viewer.signal);
    expect(publish).toHaveBeenCalledOnce();
    await driver.snapshot(operation());
    expect(f.close).not.toHaveBeenCalled();
    f.lifetime.abort();
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.onEmergencyStop).not.toHaveBeenCalled();
    await expect(driver.snapshot(operation())).rejects.toThrow("disconnected");
  });

  it("refuses to start with an aborted lifetime", async () => {
    const f = fixture();
    f.lifetime.abort();
    await expect(f.open()).rejects.toThrow();
    expect(f.sent).toHaveLength(0);
  });

  it("does not expose system control in a service or headless session", () => {
    vi.stubEnv("SESSIONNAME", "Services");
    vi.stubEnv("XDG_SESSION_TYPE", "tty");
    vi.stubEnv("DISPLAY", undefined);
    vi.stubEnv("WAYLAND_DISPLAY", undefined);
    expect(DesktopDriver.probe()).toBe(false);
  });
});

describe("native desktop helpers", () => {
  // Never inject events into the developer's current display. xvfb-run creates
  // a private display and an authorization cookie for the test process.
  it.runIf(process.platform === "linux" && process.env.YOKE_TEST_DESKTOP_X11 === "1")(
    "captures and controls an isolated X11 desktop and stops on Ctrl+Shift+F11",
    async () => {
      const tool = "/usr/bin/xvfb-run";
      expect(existsSync(tool)).toBe(true);
      const env = {
        ...process.env,
        XDG_SESSION_TYPE: "x11",
        XDG_SESSION_ID: "",
        WAYLAND_DISPLAY: "",
        DISPLAY: "",
      };
      const commands: NativeRequest[] = [
        { op: "size" },
        { op: "capture", maxWidth: 320, quality: 70, semantics: false },
        { op: "move", x: 5, y: 7 },
        { op: "click", button: "right", x: 12, y: 15 },
        { op: "scroll", x: 9, y: 20, dx: 0, dy: 100 },
        { op: "down", x: 0, y: 0 },
        { op: "move", x: 16, y: 11 },
        { op: "up" },
        { op: "key", key: "a", modifiers: ["Control"] },
        { op: "text", text: "Linux 123!" },
        { op: "key", key: "F11", modifiers: ["Control", "Shift"] },
      ];
      const stopped = vi.fn<(emergency: boolean) => void>();
      const helper = new ProcessDesktop(
        spawn(
          tool,
          ["-a", "-s", "-screen 0 640x480x24 -nolisten tcp", process.env.YOKE_DESKTOP_NATIVE!],
          { env, timeout: 18000 },
        ),
        stopped,
      );
      try {
        const size = await helper.exchange(commands[0]);
        expect(size.header).toMatchObject({ width: 640, height: 480 });
        const frame = await helper.exchange(commands[1]);
        expect(frame.header).toMatchObject({ width: 320, height: 240 });
        expect(frame.data.readUInt16BE(0)).toBe(0xffd8);
        for (const command of commands.slice(2, -1)) await helper.exchange(command);
        // The OS can deliver the hotkey before or after the final key acknowledgement.
        await helper.exchange(commands.at(-1)!).catch(() => {});
        await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith(true), { timeout: 3000 });
        await expect(helper.exchange({ op: "size" })).rejects.toThrow("disconnected");
      } finally {
        await helper.close();
      }
    },
    22000,
  );
});
