import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "agent-team-builds-"));
const children = [];
const token = () => randomBytes(32).toString("base64url");
const password = token();
const secret = token();
const center = join(root, "server");
const device = join(root, "node");

function launch(entry, dir) {
  const env = {
    ...process.env,
    VITEST: "1",
    HOME: dir,
    USERPROFILE: dir,
    AGENT_TEAM_BASE_DIR: dir,
    AGENT_TEAM_PORT: "0",
    AGENT_TEAM_HOST: "127.0.0.1",
  };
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

async function verify() {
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
  const server = launch(join(center, "server.js"), center);
  let origin;
  let output = "";
  for await (const data of server.stdout.iterator({ destroyOnReturn: false })) {
    output += data;
    origin = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (origin) break;
  }
  server.stdout.resume();
  assert.ok(origin, "Standalone center did not start");
  const response = await fetch(origin + "/login", {
    method: "POST",
    body: new URLSearchParams({ username: "probe", password }),
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "Login failed");
  const page = await fetch(origin, { headers: { cookie }, redirect: "manual" });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), readFileSync(join(center, "webview", "index.html"), "utf8"));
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
}

let timeout;
try {
  await Promise.race([
    verify(),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("Build smoke timeout")), 20000);
    }),
  ]);
  console.log("Standalone center served the built UI and accepted the portable node.");
} finally {
  clearTimeout(timeout);
  for (const child of children.reverse()) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const done = once(child, "exit");
      child.kill();
      await done;
    }
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
