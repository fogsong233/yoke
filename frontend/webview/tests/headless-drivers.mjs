import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const keys = { Tab: [9, "\uE004"], Enter: [13, "\uE007"], Escape: [27, "\uE00C"] };
const windows = process.platform === "win32";
const browserExecutables = {
  Edge:
    process.env.YOKE_EDGE ??
    (windows ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" : "microsoft-edge"),
  Firefox:
    process.env.YOKE_FIREFOX ??
    (windows ? "C:/Program Files/Mozilla Firefox/firefox.exe" : "firefox"),
};

function launchBrowser(name, args, profile, t, options) {
  const child = spawn(browserExecutables[name], args, {
    windowsHide: true,
    ...options,
    env: { ...process.env, ...options.env, TEMP: profile, TMP: profile, TMPDIR: profile },
  });
  const closed = once(child, "close");
  t.after(async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      const escalate = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 5000);
      escalate.unref();
      try {
        await closed;
      } finally {
        clearTimeout(escalate);
      }
    } else {
      await closed;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  return { child, closed };
}

async function remoteSocket(browser, profile, t) {
  const edge = browser === "Edge";
  if (!edge) {
    await writeFile(join(profile, "user.js"), 'user_pref("app.normandy.enabled", false);\n');
  }
  const args = edge
    ? [
        "--headless=new",
        "--disable-background-networking",
        "--no-first-run",
        ...(!windows ? ["--disable-gpu", "--disable-dev-shm-usage", "--password-store=basic"] : []),
        "--remote-debugging-port=0",
        "--user-data-dir=" + profile,
        "about:blank",
      ]
    : [
        "--headless",
        "--no-remote",
        "--wait-for-browser",
        "--remote-debugging-port",
        "0",
        "--profile",
        profile,
      ];
  const { child, closed } = launchBrowser(browser, args, profile, t, {
    env: edge ? process.env : { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
  });
  const endpoint = await new Promise((resolve, reject) => {
    let buffer = "";
    const deadline = setTimeout(() => {
      const detail = buffer.trim().slice(-400);
      reject(new Error(browser + " remote endpoint timed out" + (detail ? ": " + detail : "")));
    }, 45_000);
    const expectLine = edge
      ? /DevTools listening on (ws:\/\/\S+)/
      : /WebDriver BiDi listening on (ws:\/\/\S+)/;
    const parse = (data) => {
      buffer += data;
      const match = expectLine.exec(buffer);
      if (match) {
        clearTimeout(deadline);
        resolve(match[1] + (edge ? "" : "/session"));
      }
    };
    child.stdout.on("data", parse);
    child.stderr.on("data", parse);
    void closed.then(([code, signal]) => {
      clearTimeout(deadline);
      const detail = buffer.trim().slice(-400);
      reject(
        new Error(
          browser +
            " exited before connecting (" +
            (code ?? signal) +
            ")" +
            (detail ? ": " + detail : ""),
        ),
      );
    }, reject);
  });
  const socket = new WebSocket(endpoint);
  t.after(() => socket.close());
  await once(socket, "open");
  const requests = new Map();
  const messages = [];
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(data);
    if (!frame.id) {
      messages.push(frame);
      return;
    }
    const pending = requests.get(frame.id);
    if (!pending) return;
    requests.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.error) pending.reject(new Error(pending.method + ": " + JSON.stringify(frame)));
    else pending.resolve(frame.result);
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => {
        requests.delete(requestId);
        reject(new Error(browser + " timed out: " + method));
      }, 20_000);
      requests.set(requestId, { resolve, reject, timer, method });
      socket.send(
        JSON.stringify({ id: requestId, method, params, ...(sessionId && { sessionId }) }),
      );
    });
  }
  return { send, messages };
}

export async function headless(browser, t) {
  const profile = await mkdtemp(join(tmpdir(), "yoke-ui-v2-"));
  const { send, messages } = await remoteSocket(browser, profile, t);
  if (browser === "Edge") {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page("Runtime.enable");
    await page("Log.enable");
    await page("Page.enable");
    return {
      version: (await send("Browser.getVersion")).product,
      viewport: (width, height) =>
        page("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        }),
      touch: () => page("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }),
      press: async (key) => {
        const event = { key, code: key, windowsVirtualKeyCode: keys[key][0] };
        await page(
          "Input.dispatchKeyEvent",
          key === "Enter"
            ? { type: "keyDown", text: "\r", unmodifiedText: "\r", ...event }
            : { type: "rawKeyDown", ...event },
        );
        await page("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      },
      navigate: (url) => page("Page.navigate", { url }),
      value: async (expression) => {
        const response = await page("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        assert.equal(response.exceptionDetails, undefined, response.result.description);
        return response.result.value;
      },
      screenshot: async () =>
        Buffer.from((await page("Page.captureScreenshot", { format: "png" })).data, "base64"),
      drag: async (x, y, endX) => {
        await page("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await page("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await page("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: endX,
          y,
          button: "left",
          buttons: 1,
        });
        await page("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: endX,
          y,
          button: "left",
          clickCount: 1,
        });
      },
      errors: () =>
        messages
          .filter((frame) => frame.sessionId === sessionId)
          .flatMap(({ method, params }) => {
            if (method === "Runtime.exceptionThrown")
              return [
                params.exceptionDetails.exception?.description ?? params.exceptionDetails.text,
              ];
            if (method === "Runtime.consoleAPICalled" && params.type === "error")
              return [params.args.map((a) => a.value ?? a.description).join(" ")];
            if (method === "Log.entryAdded" && params.entry.level === "error")
              return [[params.entry.text, params.entry.url].filter(Boolean).join(" ")];
            return [];
          }),
    };
  }

  const { capabilities } = await send("session.new", { capabilities: { alwaysMatch: {} } });
  const { context } = await send("browsingContext.create", { type: "tab" });
  await send("session.subscribe", { events: ["log.entryAdded"] });
  return {
    version: capabilities.browserVersion,
    viewport: (width, height) =>
      send("browsingContext.setViewport", { context, viewport: { width, height } }),
    press: (key) =>
      send("input.performActions", {
        context,
        actions: [
          {
            type: "key",
            id: "keyboard",
            actions: [
              { type: "keyDown", value: keys[key][1] },
              { type: "keyUp", value: keys[key][1] },
            ],
          },
        ],
      }),
    navigate: (url) => send("browsingContext.navigate", { context, url, wait: "complete" }),
    value: async (expression) => {
      const result = await send("script.evaluate", {
        target: { context },
        expression,
        awaitPromise: true,
      });
      assert.equal(result.type, "success", result.exceptionDetails?.text);
      return result.result.value;
    },
    screenshot: async () =>
      Buffer.from((await send("browsingContext.captureScreenshot", { context })).data, "base64"),
    drag: (x, y, endX) =>
      send("input.performActions", {
        context,
        actions: [
          {
            type: "pointer",
            id: "mouse",
            parameters: { pointerType: "mouse" },
            actions: [
              { type: "pointerMove", x, y },
              { type: "pointerDown", button: 0 },
              { type: "pointerMove", x: endX, y, duration: 180 },
              { type: "pointerUp", button: 0 },
            ],
          },
        ],
      }),
    errors: () =>
      messages
        .filter(({ method, params }) => method === "log.entryAdded" && params.level === "error")
        .map(({ params }) => params.text),
  };
}
