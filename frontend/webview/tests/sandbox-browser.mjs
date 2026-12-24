import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { webAppFrameHeaders, webAppFramePath } from "agent-team-wire/protocol/web-app-frame";

const [shell, html, runtime] = await Promise.all(
  [
    "../public" + webAppFramePath,
    "../src/plugin/sandbox/yoke-plugin/index.html",
    "../src/plugin/sandbox/yoke-plugin/runtime.js",
  ].map((file) => readFile(new URL(file, import.meta.url), "utf8")),
);
const makeDocument = () =>
  html
    .replaceAll("YOKE_NONCE", randomBytes(16).toString("hex"))
    .replace("/* YOKE_RUNTIME */", () => runtime);

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

async function app(endpoints) {
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#2359ab";
  ctx.fillRect(0, 0, 5, 5);
  document.documentElement.classList.add("ready");
  document.querySelector("output").innerHTML = "<span>Ready</span>";
  let moves = 0;
  canvas.addEventListener("pointermove", () => moves++);
  canvas.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse" }));
  canvas.dispatchEvent(new PointerEvent("pointermove", { pointerType: "touch" }));
  const resized = await new Promise((resolve) => {
    const observer = new ResizeObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.contentRect.width > 0);
    });
    observer.observe(canvas);
  });
  let clicks = 0;
  const button = document.querySelector("button");
  button.addEventListener("click", () => clicks++);
  button.click();
  let patch;
  window.yoke.onPatch((value) => (patch = value));
  const themes = [];
  window.yoke.theme.subscribe((value) => themes.push(value.mode));
  const asset = await fetch("./local.json").then((response) => response.json());
  const blockedFetch = await fetch(endpoints.fetch + "/fetch").then(
    () => false,
    () => true,
  );
  const blockedXhr = await new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", endpoints.xhr + "/xhr");
    xhr.onerror = () => resolve(true);
    xhr.onload = () => resolve(false);
    xhr.send();
  });
  const image = new Image();
  image.src = endpoints.image + "/image";
  function denies(insert) {
    try {
      insert();
      return false;
    } catch (error) {
      return error instanceof TypeError;
    }
  }
  const blockedElements = ["script", "iframe", "link"].every((tag) =>
    denies(() => document.createElement(tag)),
  );
  const blockedHint = denies(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<link rel="preconnect" href="' + endpoints.hint + '">',
    );
  });
  navigator.sendBeacon(endpoints.beacon + "/beacon", "probe");
  const isolated = (() => {
    try {
      void top.document;
      return false;
    } catch {
      return true;
    }
  })();
  const [reply, fetched] = await Promise.all([
    window.yoke.call("increment", {
      asset,
      blockedFetch,
      blockedXhr,
      blockedElements,
      blockedHint,
      clicks,
      moves,
      resized,
      isolated,
      alias: window.arteam === window.yoke,
      frozen: Object.isFrozen(window.yoke) && Object.isFrozen(window.fetch),
      pixel: Array.from(ctx.getImageData(0, 0, 1, 1).data),
      dom: document.querySelectorAll("output span").length,
      classList: document.documentElement.classList.contains("ready"),
      svg: document.querySelector("circle").namespaceURI,
      theme: document.documentElement.dataset.theme,
      color: getComputedStyle(document.documentElement).getPropertyValue("--yoke-accent").trim(),
    }),
    window.yoke.fetch("https://api.example.test/quote").then(async (res) => ({
      ok: res.ok,
      status: res.status,
      contentType: res.headers.get("content-type"),
      data: await res.json(),
    })),
  ]);
  await window.yoke.sendChat(
    [
      reply.count,
      patch.data.count,
      themes.join(","),
      document.documentElement.style.colorScheme,
      fetched.status,
      fetched.data.ticker,
    ].join(";"),
  );
  location.href = endpoints.navigation + "/navigation";
}

function host(source, bundle, framePath) {
  const frame = document.createElement("iframe");
  frame.sandbox = "allow-scripts";
  frame.referrerPolicy = "no-referrer";
  frame.src = framePath;
  frame.addEventListener(
    "load",
    () => {
      const channel = new MessageChannel();
      const post = (message) => channel.port1.postMessage(JSON.stringify(message));
      let evidence;
      channel.port1.onmessage = ({ data }) => {
        const request = JSON.parse(data);
        if (request.type === "ready")
          post({
            bundle,
            patch: { revision: 0, data: { count: 1 } },
            theme: { mode: "dark", tokens: { accent: "#2359ab" } },
          });
        else if (request.method === "call" && request.args[0] === "increment") {
          evidence = request.args[1];
          post({ type: "patch", value: { revision: 1, data: { count: 2 } } });
          post({ type: "theme", value: { mode: "light", tokens: {} } });
          post({ type: "reply", id: request.id, value: { count: 2 } });
        } else if (request.method === "fetch") {
          post({
            type: "reply",
            id: request.id,
            value: {
              ok: true,
              status: 200,
              statusText: "OK",
              url: request.args[0],
              headers: { "content-type": "application/json" },
              body: '{"ticker":"NVDA"}',
              encoding: "utf8",
            },
          });
        } else if (request.method === "sendChat") {
          post({ type: "reply", id: request.id });
          void fetch("/result", {
            method: "POST",
            body: JSON.stringify({ evidence, chat: request.args[0] }),
          });
        }
      };
      frame.contentWindow.postMessage({ type: "yoke-web-app", document: source }, "*", [
        channel.port2,
      ]);
    },
    { once: true },
  );
  document.body.append(frame);
}

const browsers = [
  [
    "Edge",
    process.env.YOKE_EDGE ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    (profile) => [
      "--headless=new",
      "--disable-background-networking",
      "--no-first-run",
      "--user-data-dir=" + profile,
    ],
  ],
  [
    "Firefox",
    process.env.YOKE_FIREFOX ?? "C:/Program Files/Mozilla Firefox/firefox.exe",
    (profile) => ["--headless", "--no-remote", "--wait-for-browser", "--profile", profile],
  ],
];

for (const [name, executable, args] of browsers) {
  test(
    name + " renders the approved DOM and denies outbound connections",
    { timeout: 20_000 },
    async (t) => {
      const outbound = [];
      const endpoints = Object.fromEntries(
        await Promise.all(
          ["fetch", "xhr", "image", "hint", "beacon", "navigation"].map(async (operation) => {
            const denied = createServer((req, res) => res.writeHead(204).end());
            denied.on("connection", () => outbound.push(operation + " TCP connection"));
            denied.on("request", (req) => outbound.push(req.url));
            t.after(() => {
              denied.closeAllConnections();
              denied.close();
            });
            return [operation, await listen(denied)];
          }),
        ),
      );
      const contents = {
        "index.html":
          '<main><canvas width="16" height="16"></canvas><output></output><button>Draw</button><svg><circle r="5"/></svg></main><script src="app.js"></script>',
        "app.js":
          "(" +
          app.toString() +
          ")(" +
          JSON.stringify(endpoints) +
          ").catch((error) => window.yoke.sendChat(String(error)));",
        "local.json": '{"approved":true}',
      };
      const bundle = {
        entry: "index.html",
        assets: Object.fromEntries(
          Object.entries(contents).map(([name, content]) => [
            name,
            Buffer.from(content).toString("base64"),
          ]),
        ),
      };
      const page =
        "(" +
        host.toString() +
        ")(..." +
        JSON.stringify([makeDocument(), bundle, webAppFramePath]).replaceAll("<", "\\u003c") +
        ");";
      const result = Promise.withResolvers();
      const server = createServer(async (req, res) => {
        if (req.url === webAppFramePath) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...webAppFrameHeaders });
          res.end(shell);
        } else if (req.url === "/") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<!doctype html><body><script>" + page + "</script>");
        } else {
          if (req.url === "/result") {
            const chunks = await Array.fromAsync(req);
            result.resolve(JSON.parse(Buffer.concat(chunks).toString()));
          }
          res.writeHead(204).end();
        }
      });
      const origin = await listen(server);
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const profile = await mkdtemp(join(tmpdir(), "yoke-" + name.toLowerCase() + "-"));
      const browser = spawn(executable, [...args(profile), origin], {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      });
      const logs = [];
      browser.stderr.on("data", (chunk) => logs.push(chunk.toString()));
      t.after(() => browser.kill());
      const actual = await Promise.race([
        result.promise,
        once(browser, "exit").then(([code]) => {
          throw Error(name + " exited: " + code);
        }),
        wait(15_000, undefined, { ref: false }).then(() => {
          throw Error(name + " did not complete the view: " + logs.join(""));
        }),
      ]);
      assert.deepEqual(actual, {
        evidence: {
          asset: { approved: true },
          blockedFetch: true,
          blockedXhr: true,
          blockedElements: true,
          blockedHint: true,
          clicks: 1,
          moves: 2,
          resized: true,
          isolated: true,
          alias: true,
          frozen: true,
          pixel: [35, 89, 171, 255],
          dom: 1,
          classList: true,
          svg: "http://www.w3.org/2000/svg",
          theme: "dark",
          color: "#2359ab",
        },
        chat: "2;2;dark,light;light;200;NVDA",
      });
      await wait(500);
      assert.deepEqual(outbound, []);
    },
  );
}
