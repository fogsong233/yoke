import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { surfaceCaptureProfiles, type SurfaceLease } from "agent-team-wire/protocol/surface";
import { desktopAction, DesktopDriver } from "../../src/desktop/driver";
import { linuxHelper } from "../../src/desktop/linux";
import { windowsHelper } from "../../src/desktop/windows";
import type { NativeReply, NativeRequest } from "../../src/desktop/native";
import { SurfaceManager, type SurfaceActionContext } from "../../src/surface/manager";

const size = { width: 1920, height: 1080 };
const element = { name: "OK", role: "Button", x: 200, y: 300, width: 40, height: 20 };
const jpeg = Buffer.from([255, 216, 0, 13, 10, 255, 217]);
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllEnvs();
});

function fixture(hook?: (request: NativeRequest) => Promise<void> | void) {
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
        if (command.op === "rgba")
          return {
            header: { width: command.width, height: command.height },
            data: Buffer.alloc(command.width * command.height * 4, 255),
          };
        if (command.op === "capture")
          return {
            header: { width: 640, height: 360, ...(command.semantics && { elements: [element] }) },
            data: jpeg,
          };
        return { header: command.op === "size" ? size : {}, data: Buffer.alloc(0) };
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

  it("converts tight RGBA into even-sized I420 once at the requested network tier", async () => {
    const f = fixture();
    const driver = await f.open();
    for (const [relay, width, height] of [
      [false, 1280, 720],
      [true, 848, 476],
    ] as const) {
      const video = await driver.captureVideo(relay, operation().signal, (rgba, i420) => {
        expect(rgba.data.byteLength).toBe(width * height * 4);
        expect(i420.data.byteLength).toBe(width * height * 1.5);
        i420.data[0] = 235;
      });
      expect(video.width).toBe(width);
      expect(video.height).toBe(height);
      expect(video.data[0]).toBe(235);
    }
    expect(f.sent.map((item) => item.op)).toEqual(["size", "rgba", "rgba"]);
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
    await driver.humanInput({ type: "key", key: "x", modifiers: ["Control", "Control"] }, op);
    await driver.humanInput({ type: "nav", action: "back" }, op);
    await driver.humanInput({ type: "scroll", x: 5, y: 6, deltaX: 9, deltaY: -100 }, op);
    await driver.execute({ type: "text", text: "abcdefghijklmn😀z\r\n漢字" }, op);
    expect(sent.slice(1)).toEqual([
      { op: "click", x: 2, y: 3, button: "right" },
      { op: "key", key: "x", modifiers: ["Control"] },
      { op: "key", key: "ArrowLeft", modifiers: ["Alt"] },
      { op: "scroll", x: 5, y: 6, dx: 9, dy: -100 },
      { op: "text", text: "abcdefghijklmn😀z" },
      { op: "text", text: "\n漢字" },
    ]);
    expect(op.overlay).toHaveBeenCalledExactlyOnceWith({ action: "type", label: "Type text" });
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
  it.runIf(process.platform === "win32")(
    "compiles the Windows host without taking control",
    () => {
      const exe = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      const script = [
        "$ErrorActionPreference='Stop'",
        "$wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) WPF",
        "Add-Type -TypeDefinition ([Console]::In.ReadToEnd()) -ReferencedAssemblies 'System.Drawing','System.Web.Extensions',(Join-Path $wpf 'WindowsBase.dll'),(Join-Path $wpf 'UIAutomationClient.dll'),(Join-Path $wpf 'UIAutomationTypes.dll')",
      ].join("; ");
      const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
        input: windowsHelper,
        windowsHide: true,
        encoding: "utf8",
        timeout: 20000,
      });
      expect(result.status, result.stderr).toBe(0);
    },
    25000,
  );

  // Never inject events into the developer's current display. xvfb-run creates
  // a private display and an authorization cookie for the test process.
  it.runIf(process.platform === "linux" && process.env.YOKE_TEST_DESKTOP_X11 === "1")(
    "captures and controls an isolated X11 desktop and stops on Ctrl+Shift+F11",
    () => {
      const tool = "/usr/bin/xvfb-run";
      expect(existsSync(tool)).toBe(true);
      const env = {
        ...process.env,
        XDG_SESSION_TYPE: "x11",
        XDG_SESSION_ID: "",
        WAYLAND_DISPLAY: "",
        DISPLAY: "",
      };
      const commands = [
        { op: "size" },
        { op: "capture", maxWidth: 320, quality: 70, semantics: false },
        { op: "rgba", width: 320, height: 240 },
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
      const result = spawnSync(
        tool,
        [
          "-a",
          "-s",
          "-screen 0 640x480x24 -nolisten tcp",
          "/usr/bin/python3",
          "-I",
          "-u",
          "-c",
          linuxHelper,
        ],
        {
          env,
          input: commands.map((c) => JSON.stringify(c) + "\n").join(""),
          timeout: 18000,
        },
      );
      expect(result.status, result.stderr?.toString()).toBe(0);
      let data = result.stdout;
      const read = () => {
        const i = data.indexOf(10);
        expect(i).toBeGreaterThan(0);
        const value = JSON.parse(data.toString("utf8", 0, i)) as Record<string, unknown>;
        data = data.subarray(i + 1);
        return value;
      };
      expect(read()).toEqual({ width: 640, height: 480 });
      const frame = read();
      expect(frame).toMatchObject({ width: 320, height: 240 });
      expect(data.readUInt16BE(0)).toBe(0xffd8);
      data = data.subarray(Number(frame.bytes));
      expect(read()).toMatchObject({ width: 320, height: 240, bytes: 320 * 240 * 4 });
      data = data.subarray(320 * 240 * 4);
      for (let i = 3; i < commands.length - 1; i++) expect(read()).toEqual({});
      expect(read()).toMatchObject({ stop: true });
    },
    22000,
  );
});
