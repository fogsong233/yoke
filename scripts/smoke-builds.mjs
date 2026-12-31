import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebSocket } from "ws";
import TOML from "@iarna/toml";
import { verifyStudioStyles } from "./verify-webview.mjs";

const root = mkdtempSync(join(tmpdir(), "yoke-builds-"));
const children = [];
const token = () => randomBytes(32).toString("base64url");
const password = token();
const secret = token();
const center = join(root, "server");
const device = join(root, "node");
const combined = join(root, "combined");

function launch(entry, dir) {
  const env = {
    ...process.env,
    VITEST: "1",
    HOME: dir,
    USERPROFILE: dir,
    YOKE_DATA_DIR: dir,
    YOKE_PORT: "0",
    YOKE_HOST: "127.0.0.1",
  };
  delete env.YOKE_CONFIG;
  delete env.YOKE_WEB_DIR;
  delete env.AGENT_TEAM_WEB_DIR;
  delete env.NODE_PATH;
  const child = spawn(process.execPath, [entry], {
    cwd: dir,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return child;
}

async function originOf(server) {
  let output = "";
  for await (const data of server.stdout.iterator({ destroyOnReturn: false })) {
    output += data;
    const origin = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (origin) {
      server.stdout.resume();
      return origin;
    }
  }
  throw Error("Center did not start");
}

async function verifyWebview(origin, webview) {
  verifyStudioStyles(webview);
  const login = await fetch(origin + "/login");
  assert.equal(login.status, 200);
  assert.match(await login.text(), /<title>Sign in · Yoke<\/title>/);
  for (const asset of ["yoke-icon.svg", "yoke-mark-dark.svg", "yoke-mark-light.svg"]) {
    const response = await fetch(origin + "/" + asset, { redirect: "manual" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), readFileSync(join(webview, asset), "utf8"));
  }
  const response = await fetch(origin + "/login", {
    method: "POST",
    body: new URLSearchParams({ username: "probe", password }),
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "Login failed");
  const page = await fetch(origin, { headers: { cookie }, redirect: "manual" });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), readFileSync(join(webview, "index.html"), "utf8"));
  const frame = await fetch(origin + "/yoke-plugin/frame.html", { headers: { cookie } });
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get("Connection-Allowlist"), "()");
  assert.equal(await frame.text(), readFileSync(join(webview, "yoke-plugin/frame.html"), "utf8"));
  return cookie;
}

async function verify() {
  for (const file of [
    "dist/history-worker.js",
    "dist/plugin-readonly-worker.js",
    "dist/node/node.js",
    "dist/node/history-worker.js",
    "dist/node/plugin-readonly-worker.js",
    "dist/node/package.json",
    "dist/node/package-lock.json",
    "dist/node/skills/browser-control/SKILL.md",
  ])
    accessSync(resolve(file));
  const lock = JSON.parse(readFileSync(resolve("dist/node/package-lock.json"), "utf8"));
  for (const [name, entry] of Object.entries(lock.packages))
    assert.ok(!entry.link, `Standalone node lock links ${name} to ${entry.resolved}`);
  mkdirSync(center);
  for (const file of ["package.json", "server.js", "history-worker.js", "webview"])
    cpSync(resolve("dist/server", file), join(center, file), { recursive: true });
  mkdirSync(device);
  assert.deepEqual(JSON.parse(readFileSync(join(center, "package.json"), "utf8")).dependencies, {});
  writeFileSync(
    join(center, "config.toml"),
    [
      "[server]",
      "enabled=true",
      "[node]",
      "enabled=false",
      "[auth]",
      'username="probe"',
      'password="' + password + '"',
      'session_secret="' + token() + '"',
      "[nodes.probe]",
      'label="Build smoke"',
      'token_sha256="' + createHash("sha256").update(secret).digest("hex") + '"',
    ].join("\n"),
    { mode: 0o600 },
  );
  const origin = await originOf(launch(join(center, "server.js"), center));
  const cookie = await verifyWebview(origin, join(center, "webview"));
  const url = origin.replace("http:", "ws:");
  writeFileSync(
    join(device, "config.toml"),
    [
      "[server]",
      "enabled=false",
      "[node]",
      "enabled=true",
      "portable=true",
      'id="probe"',
      'url="' + url + '/api/node"',
      'token="' + secret + '"',
    ].join("\n"),
    { mode: 0o600 },
  );
  const nodePath = resolve("dist/node/node.js");
  const ws = new WebSocket(url, { headers: { cookie, origin } });
  try {
    await new Promise((resolve, reject) => {
      ws.on("error", reject);
      ws.on("close", () => reject(Error("Panel disconnected")));
      ws.on("message", (frame) => {
        const message = JSON.parse(frame.toString());
        if (message.type === "init") {
          const node = launch(nodePath, device);
          node.stdout.resume();
          node.on("error", reject);
          node.on("exit", () => reject(Error("Execution node exited before connecting")));
        }
        if (
          message.type === "hosts_update" &&
          message.hosts.some((h) => h.id === "probe" && h.connected)
        )
          resolve();
      });
    });
  } finally {
    ws.terminate();
  }

  mkdirSync(combined);
  const config = TOML.parse(readFileSync(join(center, "config.toml"), "utf8"));
  config.node.enabled = true;
  config.storage = { data_dir: "../heavy data" };
  writeFileSync(join(combined, "config.toml"), TOML.stringify(config), { mode: 0o600 });
  const local = await originOf(launch(resolve("dist/server.js"), combined));
  await verifyWebview(local, resolve("dist/webview"));
  const data = join(root, "heavy data");
  accessSync(join(data, ".yoke", "cache", "history.db"));
  accessSync(join(data, "uploads"));
  assert.throws(() => accessSync(join(combined, ".yoke")));
  assert.throws(() => accessSync(join(data, "config.toml")));
}

let timeout;
try {
  await Promise.race([
    verify(),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("Build smoke timeout")), 20000);
    }),
  ]);
  console.log(
    "Combined and standalone centers served the built UI. The standalone center accepted the portable node.",
  );
} finally {
  clearTimeout(timeout);
  const leakedChildren = [];
  const reaped = await Promise.allSettled(
    children.map(async (child) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      const done = once(child, "exit", { signal: AbortSignal.timeout(5000) });
      child.kill();
      try {
        await done;
      } catch (error) {
        if (error.name !== "AbortError") throw error;
        leakedChildren.push(child.pid);
        const forced = once(child, "exit", { signal: AbortSignal.timeout(5000) });
        child.kill("SIGKILL");
        await forced;
      }
    }),
  );
  if (process.env.YOKE_BUILD_SMOKE_LEAK_REPORT)
    writeFileSync(process.env.YOKE_BUILD_SMOKE_LEAK_REPORT, JSON.stringify({ leakedChildren }));
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  assert.deepEqual(leakedChildren, [], "Smoke processes did not exit on shutdown");
  for (const result of reaped) if (result.status === "rejected") throw result.reason;
}
