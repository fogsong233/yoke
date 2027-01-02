import { restrictDirectory } from "../../../server/local/platform/private-files";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserDriver,
  connectCdpWebSocket,
  type BrowserConnection,
  type CdpTransport,
} from "../../src/browser/driver";
import { cd4aConfigPath } from "../../src/browser/setup";
import { surfaceCaptureProfiles } from "yoke-wire/protocol/surface";

const cleanups: (() => void | Promise<void>)[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  vi.unstubAllEnvs();
});

function tmpDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-team-surface-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function jpeg(width: number, height: number) {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0,
    11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
    0xff,
    0xd9,
  ]).toString("base64");
}

type Event = Parameters<Parameters<CdpTransport["onEvent"]>[0]>[0];
type Command = Parameters<CdpTransport["send"]>;

class FakeCdp implements CdpTransport {
  private readonly listeners = new Set<(event: Event) => void>();
  private readonly closes = new Set<() => void>();
  readonly commands: Command[] = [];
  readonly value = vi.fn<(method: string, params?: Command[1]) => unknown>((method) => {
    switch (method) {
      case "Target.createTarget":
        return { targetId: "tab" };
      case "Target.attachToTarget":
        return { sessionId: "page" };
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: "main" } } };
      case "Page.createIsolatedWorld":
        return { executionContextId: 7 };
      case "Page.getLayoutMetrics":
        return {
          cssVisualViewport: { clientWidth: 1280, clientHeight: 720, pageX: 0, pageY: 100 },
        };
      case "Accessibility.getFullAXTree":
        return {
          nodes: [
            {
              backendDOMNodeId: 1,
              role: { value: "RootWebArea" },
              properties: [{ name: "focusable", value: { value: true } }],
            },
            { backendDOMNodeId: 7, role: { value: "button" }, name: { value: " Sign  in " } },
            {
              backendDOMNodeId: 8,
              role: { value: "textbox" },
              name: { value: "Password" },
              value: { value: "private" },
            },
            {
              backendDOMNodeId: 9,
              role: { value: "button" },
              properties: [{ name: "disabled", value: { value: true } }],
            },
            { ignored: true, backendDOMNodeId: 10, role: { value: "link" } },
          ],
        };
      case "DOM.getContentQuads":
        return { quads: [[2, 10, 32, 10, 32, 40, 2, 40]] };
      case "DOM.getNodeForLocation":
        return { backendNodeId: 7 };
      case "DOM.resolveNode":
        return { object: { objectId: "focused-element" } };
      case "Runtime.callFunctionOn":
        return { result: { value: true } };
      case "Runtime.evaluate":
        return {
          result: {
            value: {
              url: "https://site.test/account?auth=private#secret",
              title: " Account ",
            },
          },
        };
      case "Page.captureScreenshot":
        return { data: jpeg(640, 360) };
      case "Page.getNavigationHistory":
        return { currentIndex: 1, entries: [{ id: 4 }, { id: 7 }] };
      default:
        return {};
    }
  });

  async send<T>(...command: Command): Promise<T> {
    this.commands.push(command);
    return (await this.value(command[0], command[1])) as T;
  }

  onEvent(listener: (event: Event) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onClose(listener: () => void) {
    this.closes.add(listener);
    return () => {
      this.closes.delete(listener);
    };
  }

  event(method: string, params?: Event["params"], sessionId = "page") {
    for (const listener of this.listeners) listener({ method, params, sessionId });
  }

  close() {
    for (const listener of this.closes) listener();
    this.closes.clear();
    this.listeners.clear();
  }
}

async function fixture() {
  const cdp = new FakeCdp();
  const baseDir = path.join(os.tmpdir(), "surface-browser");
  const connect = vi.fn((_plan: BrowserConnection) => Promise.resolve(cdp));
  const driver = await BrowserDriver.open({ restrictDirectory, baseDir }, connect);
  cleanups.push(() => driver.close());
  const cancel = new AbortController();
  const operation = {
    signal: cancel.signal,
    check: () => cancel.signal.throwIfAborted(),
    overlay: vi.fn(),
  };
  return { cdp, baseDir, connect, driver, operation, cancel };
}

describe("BrowserDriver", () => {
  it("uses an isolated persistent headless profile by default", async () => {
    const { baseDir, connect, cdp, driver } = await fixture();
    expect(connect).toHaveBeenCalledWith({
      mode: "isolated",
      profileDir: path.join(baseDir, "browser-profile"),
      headless: true,
    });
    expect(cdp.commands.slice(0, 2)).toEqual([
      ["Target.createTarget", { url: "about:blank", background: false }],
      ["Target.attachToTarget", { targetId: "tab", flatten: true }],
    ]);
    expect(await driver.size()).toEqual({ width: 1280, height: 720 });
    await driver.close();
    expect(cdp.commands.at(-1)?.[0]).toBe("Browser.close");
  });

  it("attaches through the existing cd4a endpoint and closes only its own tab", async () => {
    const homeDir = tmpDir();
    vi.stubEnv("XDG_CONFIG_HOME", path.join(homeDir, ".config"));
    const config = cd4aConfigPath(homeDir);
    mkdirSync(path.dirname(config), { recursive: true });
    writeFileSync(
      config,
      JSON.stringify({
        wsEndpoint: "ws://127.0.0.1:40123/cdp",
        wsHeaders: JSON.stringify({ Authorization: "Bearer test-token" }),
      }),
    );
    const cdp = new FakeCdp();
    const connect = vi.fn(() => Promise.resolve(cdp));
    const driver = await BrowserDriver.open(
      { restrictDirectory, baseDir: homeDir, homeDir, mode: "attach" },
      connect,
    );
    cleanups.push(() => driver.close());
    expect(connect).toHaveBeenCalledWith({
      mode: "attach",
      endpoint: "ws://127.0.0.1:40123/cdp",
      headers: { Authorization: "Bearer test-token" },
    });
    expect(cdp.commands[0]).toEqual([
      "Target.createTarget",
      { url: "about:blank", background: true },
    ]);
    await driver.close();
    expect(cdp.commands.at(-1)).toEqual(["Target.closeTarget", { targetId: "tab" }]);
  });

  it("borrows exactly the locally selected web tab, without opening or closing it", async () => {
    const cdp = new FakeCdp();
    const options = {
      restrictDirectory,
      baseDir: tmpDir(),
      mode: "attach" as const,
      targetId: "chosen",
      wsEndpoint: "ws://127.0.0.1:9000/cdp",
    };
    cdp.value.mockReturnValueOnce({
      targetInfo: { type: "page", targetId: "chosen", url: "https://example.test/" },
    });
    const driver = await BrowserDriver.open(options, () => Promise.resolve(cdp));
    await driver.close();
    expect(cdp.commands.slice(0, 2)).toEqual([
      ["Target.getTargetInfo", { targetId: "chosen" }],
      ["Target.attachToTarget", { targetId: "chosen", flatten: true }],
    ]);
    expect(cdp.commands.map((c) => c[0])).not.toContain("Target.closeTarget");
    const wrong = new FakeCdp();
    wrong.value.mockReturnValueOnce({
      targetInfo: { type: "page", targetId: "other", url: "https://example.test/" },
    });
    await expect(BrowserDriver.open(options, () => Promise.resolve(wrong))).rejects.toThrow(
      /unavailable/,
    );
    expect(wrong.commands).toHaveLength(1);
  });

  it("attaches using the daily Chrome DevToolsActivePort file", async () => {
    const dir = tmpDir();
    writeFileSync(
      path.join(dir, "DevToolsActivePort"),
      "43567\r\n/devtools/browser/owned-browser\r\n",
    );
    const connect = vi.fn(() => Promise.resolve(new FakeCdp()));
    const driver = await BrowserDriver.open(
      { restrictDirectory, baseDir: dir, mode: "attach", userDataDir: dir },
      connect,
    );
    cleanups.push(() => driver.close());
    expect(connect).toHaveBeenCalledWith({
      mode: "attach",
      endpoint: "ws://127.0.0.1:43567/devtools/browser/owned-browser",
    });
  });

  it("returns an AX snapshot and maps browser refs to DOM geometry and action overlays", async () => {
    const { driver, cdp, operation } = await fixture();
    const snapshot = await driver.snapshot(operation);
    expect(snapshot).toEqual({
      url: "https://site.test/account",
      title: "Account",
      elements: [
        { ref: "e1", role: "button", name: "Sign in" },
        { ref: "e2", role: "textbox", name: "Password" },
      ],
    });
    expect(cdp.commands.map(([method]) => method)).not.toContain("Page.captureScreenshot");
    await driver.execute({ type: "click", ref: "e1" }, operation);
    expect(cdp.commands).toContainEqual([
      "DOM.getContentQuads",
      { backendNodeId: 7 },
      expect.objectContaining({ sessionId: "page" }),
    ]);
    expect(operation.overlay).toHaveBeenLastCalledWith({
      action: "click",
      label: "Sign in",
      point: { x: 17, y: 25 },
      rect: { x: 2, y: 10, w: 30, h: 30 },
    });
    await driver.execute({ type: "type", ref: "e2", text: "secret" }, operation);
    expect(cdp.commands).toContainEqual(["DOM.focus", { backendNodeId: 8 }, expect.anything()]);
    expect(operation.overlay).toHaveBeenLastCalledWith({ action: "type", label: "Type text" });
    await driver.execute({ type: "click", x: 9, y: 20 }, operation);
    expect(operation.overlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "click", point: { x: 9, y: 20 } }),
    );
    cdp.event("Page.frameNavigated");
    await expect(driver.execute({ type: "click", ref: "e1" }, operation)).rejects.toThrow(
      "Unknown browser reference",
    );
    await expect(driver.execute({ type: "click", x: 1280, y: 0 }, operation)).rejects.toThrow(
      "outside",
    );
  });

  it("retries a snapshot during navigation and discovers controls in a child frame", async () => {
    const { driver, cdp, operation } = await fixture();
    const base = cdp.value.getMockImplementation()!;
    let changed = false;
    cdp.value.mockImplementation((method, params) => {
      if (method === "Page.getFrameTree")
        return { frameTree: { frame: { id: "main" }, childFrames: [{ frame: { id: "child" } }] } };
      if (method === "Accessibility.getFullAXTree") {
        if (params?.frameId === "child")
          return {
            nodes: [
              { backendDOMNodeId: 57, role: { value: "button" }, name: { value: "Continue" } },
            ],
          };
        if (!changed) {
          changed = true;
          cdp.event("Page.frameNavigated");
        }
      }
      return base(method, params);
    });
    const page = await driver.snapshot(operation);
    expect(page.elements.map(({ name }) => name)).toEqual(["Sign in", "Password", "Continue"]);
    expect(
      cdp.commands.filter(([method]) => method === "Accessibility.getFullAXTree"),
    ).toHaveLength(4);
  });

  it("rejects an occluded ref and accepts a hit on a child of the selected element", async () => {
    const { driver, cdp, operation } = await fixture();
    await driver.snapshot(operation);
    const base = cdp.value.getMockImplementation()!;
    let hit = 90;
    cdp.value.mockImplementation((method, params) => {
      if (method === "DOM.getNodeForLocation") return { backendNodeId: hit };
      if (method === "DOM.describeNode")
        return { node: { backendNodeId: 7, children: [{ backendNodeId: 91 }] } };
      return base(method, params);
    });
    await expect(driver.execute({ type: "click", ref: "e1" }, operation)).rejects.toThrow(
      "element is covered",
    );
    expect(cdp.commands.map(([method]) => method)).not.toContain("Input.synthesizeTapGesture");
    hit = 91;
    await driver.execute({ type: "click", ref: "e1" }, operation);
    expect(cdp.commands.at(-1)).toEqual([
      "Input.synthesizeTapGesture",
      { x: 17, y: 25, duration: 0, tapCount: 1, gestureSourceType: "mouse" },
      expect.objectContaining({ sessionId: "page" }),
    ]);
  });

  it("does not insert text if a reference redirects focus", async () => {
    const { driver, cdp, operation } = await fixture();
    const { elements } = await driver.snapshot(operation);
    const base = cdp.value.getMockImplementation()!;
    cdp.value.mockImplementation((method, params) =>
      method === "Runtime.callFunctionOn" ? { result: { value: false } } : base(method, params),
    );
    await expect(
      driver.execute({ type: "type", ref: elements[1].ref, text: "private" }, operation),
    ).rejects.toThrow("did not retain focus");
    expect(cdp.commands.map(([method]) => method)).not.toContain("Input.insertText");
    expect(cdp.commands.at(-1)?.[0]).toBe("Runtime.releaseObject");
  });

  it("limits evaluation to isolated DOM projections and guards navigation", async () => {
    const { driver, cdp, operation } = await fixture();
    await expect(
      driver.execute({ type: "navigate", url: "javascript:document.cookie" }, operation),
    ).rejects.toThrow("Unsupported browser URL");
    await expect(
      driver.execute({ type: "navigate", url: "https://user:pass@site.test" }, operation),
    ).rejects.toThrow("Unsupported browser URL");
    await driver.execute(
      { type: "navigate", url: "https://site.test/login?auth=private" },
      operation,
    );
    expect(operation.overlay).toHaveBeenLastCalledWith({ action: "navigate", label: "Navigate" });
    const defaults = cdp.value.getMockImplementation()!;
    cdp.value.mockImplementation((method, params) =>
      method === "Runtime.evaluate" ? { result: { value: 3 } } : defaults(method, params),
    );
    const selector = 'a[name="login"]';
    await expect(
      driver.execute({ type: "eval", query: { read: "count", selector } }, operation),
    ).resolves.toBe(3);
    expect(cdp.commands.at(-1)).toEqual([
      "Runtime.evaluate",
      {
        expression: "document.querySelectorAll(" + JSON.stringify(selector) + ").length",
        returnByValue: true,
        contextId: 7,
        timeout: 2000,
      },
      expect.objectContaining({ sessionId: "page" }),
    ]);
    await expect(
      driver.execute({ type: "eval", query: { read: "cookie" as "title" } }, operation),
    ).rejects.toThrow("Unsupported browser evaluation");
    expect(
      cdp.commands.some(
        ([method]) => method.startsWith("Network.") || method.startsWith("Storage."),
      ),
    ).toBe(false);
  });

  it("dispatches pointer, scroll, keyboard, text, and navigation input without bringing the page forward", async () => {
    const { driver, cdp, operation } = await fixture();
    await driver.humanInput({ type: "click", button: "right", x: 12, y: 5 }, operation);
    await driver.humanInput(
      { type: "click", button: "left", x: 15, y: 6, modifiers: ["Control"] },
      operation,
    );
    await driver.humanInput({ type: "move", x: 14, y: 5 }, operation);
    await driver.humanInput(
      { type: "key", key: "A", code: "KeyA", modifiers: ["Shift", "Control"] },
      operation,
    );
    await driver.humanInput({ type: "text", text: "登录" }, operation);
    await driver.execute({ type: "scroll", deltaX: 4, deltaY: 60 }, operation);
    await driver.humanInput(
      { type: "scroll", x: 15, y: 6, deltaX: 0, deltaY: -120, modifiers: ["Control"] },
      operation,
    );
    await driver.humanInput({ type: "nav", action: "back" }, operation);
    expect(
      cdp.commands
        .filter(
          ([method]) => method.startsWith("Input.") || method === "Page.navigateToHistoryEntry",
        )
        .map(([method, params]) => [method, params]),
    ).toEqual([
      [
        "Input.dispatchMouseEvent",
        { type: "mousePressed", button: "right", clickCount: 1, x: 12, y: 5 },
      ],
      [
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", button: "right", clickCount: 1, x: 12, y: 5 },
      ],
      [
        "Input.dispatchMouseEvent",
        { type: "mousePressed", button: "left", clickCount: 1, x: 15, y: 6, modifiers: 2 },
      ],
      [
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", button: "left", clickCount: 1, x: 15, y: 6, modifiers: 2 },
      ],
      ["Input.dispatchMouseEvent", { type: "mouseMoved", x: 14, y: 5 }],
      [
        "Input.dispatchKeyEvent",
        { type: "rawKeyDown", key: "A", code: "KeyA", modifiers: 10, windowsVirtualKeyCode: 65 },
      ],
      [
        "Input.dispatchKeyEvent",
        { type: "keyUp", key: "A", code: "KeyA", modifiers: 10, windowsVirtualKeyCode: 65 },
      ],
      ["Input.insertText", { text: "登录" }],
      ["Input.dispatchMouseEvent", { type: "mouseWheel", deltaX: 4, deltaY: 60, x: 640, y: 360 }],
      [
        "Input.dispatchMouseEvent",
        { type: "mouseWheel", deltaX: 0, deltaY: -120, x: 15, y: 6, modifiers: 2 },
      ],
      ["Page.navigateToHistoryEntry", { entryId: 4 }],
    ]);
    expect(cdp.commands.map(([method]) => method)).not.toContain("Page.bringToFront");
  });

  it("submits an AI click as a single gesture and drops its acknowledgement after revocation", async () => {
    const { driver, cdp, operation, cancel } = await fixture();
    const baseline = cdp.value.getMockImplementation()!;
    const pressure = deferred<void>();
    const sent = deferred<void>();
    cdp.value.mockImplementation((method, params) => {
      if (method === "Input.synthesizeTapGesture") {
        sent.resolve();
        return pressure.promise;
      }
      return baseline(method, params);
    });
    const done = driver.execute({ type: "click", x: 10, y: 20 }, operation);
    const failed = expect(done).rejects.toThrow("revoked");
    await sent.promise;
    cancel.abort(Error("revoked"));
    pressure.resolve();
    await failed;
    const mouse = cdp.commands.filter(([method]) => method.startsWith("Input."));
    expect(mouse).toHaveLength(1);
    expect(mouse[0][0]).toBe("Input.synthesizeTapGesture");
  });

  it("cancels a revoked mouse swipe before releasing outside the viewport", async () => {
    const { driver, cdp, operation, cancel } = await fixture();
    const baseline = cdp.value.getMockImplementation()!;
    const moved = deferred<void>();
    const moveAck = deferred<void>();
    cdp.value.mockImplementation((method, params) => {
      if (method === "Input.dispatchMouseEvent" && params?.type === "mouseMoved") {
        moved.resolve();
        return moveAck.promise;
      }
      return baseline(method, params);
    });
    const result = driver.humanInput(
      { type: "swipe", x1: 10, y1: 20, x2: 60, y2: 40, durationMs: 1200 },
      operation,
    );
    const revoked = expect(result).rejects.toThrow("revoked");
    await moved.promise;
    cancel.abort(Error("revoked"));
    moveAck.resolve();
    await revoked;

    const mouse = cdp.commands
      .filter(([method]) => method.startsWith("Input."))
      .map(([method, params]) => [method, params]);
    expect(mouse.slice(2)).toEqual([
      ["Input.cancelDragging", undefined],
      [
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", x: -1, y: -1, button: "left", buttons: 0, clickCount: 0 },
      ],
    ]);
    expect(mouse[0][1]).toMatchObject({ type: "mousePressed", clickCount: 0 });
    expect(mouse[1][1]).toMatchObject({ type: "mouseMoved", button: "left", buttons: 1 });
  });

  it("submits key release before waiting for the press acknowledgement", async () => {
    const { driver, cdp, operation, cancel } = await fixture();
    const baseline = cdp.value.getMockImplementation()!;
    const pressed = deferred<void>();
    const pressAck = deferred<void>();
    cdp.value.mockImplementation((method, params) => {
      if (method === "Input.dispatchKeyEvent" && params?.type === "rawKeyDown") {
        pressed.resolve();
        return pressAck.promise;
      }
      return baseline(method, params);
    });
    const result = driver.humanInput(
      { type: "key", key: "ArrowLeft", code: "ArrowLeft" },
      operation,
    );
    const revoked = expect(result).rejects.toThrow("revoked");
    await pressed.promise;
    cancel.abort(Error("revoked"));
    const events = cdp.commands
      .filter(([method]) => method === "Input.dispatchKeyEvent")
      .map(([, params]) => params?.type);
    pressAck.resolve();
    await revoked;
    expect(events).toEqual(["rawKeyDown", "keyUp"]);
  });

  it("acknowledges cast frames and bounds their actual JPEG dimensions", async () => {
    const { driver, cdp } = await fixture();
    const cast = new AbortController();
    const delivered = vi.fn();
    await driver.startScreencast(surfaceCaptureProfiles.relay, delivered, cast.signal);
    expect(cdp.commands.at(-1)?.slice(0, 2)).toEqual([
      "Page.startScreencast",
      { format: "jpeg", maxWidth: 640, quality: 45, everyNthFrame: 1 },
    ]);
    expect(cdp.commands.at(-1)?.[2]?.signal).toBeInstanceOf(AbortSignal);
    cdp.event("Page.screencastFrame", { sessionId: 3, data: jpeg(641, 360) });
    cdp.event("Page.screencastFrame", { sessionId: 4, data: jpeg(640, 360) });
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered).toHaveBeenCalledWith(
      expect.objectContaining({ mime: "image/jpeg", width: 640, height: 360 }),
    );
    expect(cdp.commands.at(-1)).toEqual([
      "Page.screencastFrameAck",
      { sessionId: 4 },
      expect.anything(),
    ]);
    cast.abort();
    cdp.event("Page.screencastFrame", { sessionId: 5, data: jpeg(640, 360) });
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(cdp.commands.at(-1)?.[0]).toEqual("Page.stopScreencast");
    const frame = await driver.captureFrame(
      surfaceCaptureProfiles.server,
      new AbortController().signal,
    );
    expect(frame).toMatchObject({ width: 640, height: 360 });
    expect(cdp.commands.at(-1)?.[1]).toEqual({
      format: "jpeg",
      quality: 40,
      captureBeyondViewport: true,
      clip: { x: 0, y: 100, width: 1280, height: 720, scale: 0.5 },
    });
  });

  it("samples when Chrome cannot stream a background tab and stops as soon as native frames resume", async () => {
    const { driver, cdp } = await fixture();
    const defaults = cdp.value.getMockImplementation()!;
    cdp.value.mockImplementation((method, params) => {
      if (method === "Page.startScreencast") throw Error("Target not visible");
      return defaults(method, params);
    });
    const cast = new AbortController();
    const frames = vi.fn();
    vi.useFakeTimers();
    try {
      await driver.startScreencast(surfaceCaptureProfiles.relay, frames, cast.signal);
      await vi.advanceTimersByTimeAsync(667);
      expect(frames).toHaveBeenCalledTimes(1);
      cdp.event("Page.screencastFrame", { sessionId: 1, data: jpeg(8, 8) });
      await vi.advanceTimersByTimeAsync(2000);
      expect(frames).toHaveBeenCalledTimes(2);
      cdp.event("Page.screencastVisibilityChanged", { visible: false });
      await vi.advanceTimersByTimeAsync(667);
      expect(frames).toHaveBeenCalledTimes(3);
      cast.abort();
      await vi.advanceTimersByTimeAsync(2000);
      expect(frames).toHaveBeenCalledTimes(3);
    } finally {
      cast.abort();
      vi.useRealTimers();
    }
  });
});

it("round-trips CDP over the WebSocket transport and discards cancelled replies", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  cleanups.push(async () => {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) =>
    server.once("listening", resolve).once("error", reject),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing socket address");
  const received = deferred<void>();
  const auth = vi.fn();
  server.on("connection", (client, request) => {
    auth(request.headers.authorization);
    client.on("message", (data: Buffer) => {
      const message = JSON.parse(data.toString()) as {
        id: number;
        method: string;
        sessionId?: string;
      };
      if (message.method === "Wait") {
        received.resolve();
        setTimeout(() => {
          if (client.readyState === client.OPEN)
            client.send(JSON.stringify({ id: message.id, result: "late" }));
        }, 5);
      } else client.send(JSON.stringify({ id: message.id, result: message.sessionId }));
    });
  });
  const transport = await connectCdpWebSocket("ws://127.0.0.1:" + address.port, {
    Authorization: "Bearer fake",
  });
  cleanups.push(() => transport.close());
  expect(auth).toHaveBeenCalledWith("Bearer fake");
  await expect(transport.send("Page.enable", undefined, { sessionId: "target" })).resolves.toBe(
    "target",
  );
  const cancel = new AbortController();
  const pending = expect(
    transport.send("Wait", undefined, { signal: cancel.signal }),
  ).rejects.toThrow("cancelled");
  await received.promise;
  cancel.abort(Error("cancelled"));
  await pending;
  await expect(transport.send("Page.enable", undefined, { sessionId: "again" })).resolves.toBe(
    "again",
  );
  await expect(connectCdpWebSocket("ws://remote.test/cdp")).rejects.toThrow(
    "loopback WebSocket or TLS",
  );
});

it("dispatches live down/move/up pointer drags and cancels held drag on releaseInput", async () => {
  const { cdp, driver, operation } = await fixture();
  await driver.humanInput(
    { type: "down", x: 10, y: 20, button: "left", modifiers: ["Control"] },
    operation,
  );
  await driver.humanInput({ type: "move", x: 40, y: 50 }, operation);
  await driver.humanInput({ type: "up", x: 80, y: 90, button: "left" }, operation);
  const mouseEvents = cdp.commands
    .filter(([method]) => method === "Input.dispatchMouseEvent")
    .map(([method, params]) => [method, params]);
  expect(mouseEvents).toEqual([
    [
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x: 10,
        y: 20,
        button: "left",
        buttons: 1,
        clickCount: 1,
        modifiers: 2,
      },
    ],
    [
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 40, y: 50, button: "left", buttons: 1, modifiers: 2 },
    ],
    [
      "Input.dispatchMouseEvent",
      {
        type: "mouseReleased",
        x: 80,
        y: 90,
        button: "left",
        buttons: 0,
        clickCount: 1,
        modifiers: 2,
      },
    ],
  ]);

  cdp.commands.length = 0;
  await driver.humanInput({ type: "down", x: 12, y: 24, button: "right" }, operation);
  await driver.releaseInput();
  expect(cdp.commands.slice(-2).map(([method, params]) => [method, params])).toEqual([
    ["Input.cancelDragging", undefined],
    [
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: -1, y: -1, button: "right", buttons: 0, clickCount: 0 },
    ],
  ]);
});
