import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { verifyNative } from "./native.mjs";
import { verifyStudioStyles } from "../verify-webview.mjs";

const checkout = resolve(import.meta.dirname, "../..");
mkdirSync(join(checkout, ".agent-team"), { recursive: true });
const root = mkdtempSync(join(checkout, ".agent-team/desktop-smoke-"));
const runtime = resolve(
  process.env.YOKE_TEST_RUNTIME ?? join(checkout, "frontend/desktop/dist/runtime"),
);
const node = join(runtime, process.platform === "win32" ? "node.exe" : "node");
const center = join(root, "center");
const data = join(root, "Yoke Data");
const config = join(root, "settings", "desktop.toml");
const job = join(root, "job");
const children = new Set();
const timeout = AbortSignal.timeout(120000);
const secret = () => randomBytes(32).toString("base64url");
const password = secret();
const token = secret();
const device = "smoke";
let panel;
const env = {
  PATH: "",
  HOME: root,
  USERPROFILE: root,
  LOCALAPPDATA: join(root, "AppData/Local"),
  APPDATA: join(root, "AppData/Roaming"),
  TMPDIR: root,
  TEMP: root,
  TMP: root,
  CODEX_HOME: join(root, "codex"),
  AGENT_TEAM_CODEX_BIN: node,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "share"),
  WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
  ...(process.platform === "win32" && {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
  }),
  ...(process.platform === "linux" &&
    Object.fromEntries(
      [
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "XDG_SESSION_TYPE",
        "DBUS_SESSION_BUS_ADDRESS",
        "XAUTHORITY",
      ]
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]),
    )),
};

function cli(...args) {
  return spawnSync(node, [join(runtime, "cli.cjs"), ...args], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: "utf8",
    timeout: 12000,
  });
}
function bootstrap(...args) {
  const result = cli("bootstrap", ...args);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(password) && !result.stdout.includes(token));
  return JSON.parse(result.stdout);
}

function launch(base, request) {
  const child = spawn(node, [join(runtime, "sidecar.cjs")], {
    cwd: base,
    env: base === data ? env : { ...env, AGENT_TEAM_BASE_DIR: base },
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(child);
  child.stdin.write(JSON.stringify(request) + "\n");
  const lines = createInterface({ input: child.stdout });
  const reports = lines[Symbol.asyncIterator]();
  return {
    async disable(request, fault = false) {
      child.stdin.write(JSON.stringify({ type: "desktop_access", enabled: false, request }) + "\n");
      const result = await this.next();
      assert.deepEqual(result.receipt, {
        request,
        enabled: false,
        outcome: fault ? "save_failed" : "applied",
      });
      assert.equal(result.desktop, false);
    },
    async next() {
      const { value, done } = await reports.next();
      assert.ok(!done, "Sidecar exited without reporting status");
      assert.ok(!value.includes(token) && !value.includes(password), "Status exposed credentials");
      return JSON.parse(value);
    },
    async close() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, "exit", { signal: timeout });
      children.delete(child);
      assert.equal(child.exitCode, 0, "Sidecar did not shut down cleanly");
    },
  };
}

function recordedAgent() {
  const transcript = readFileSync(join(checkout, "node/tests/snap/codex/resume.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const recording = transcript.slice(
    0,
    transcript.findIndex((item) => item.step?.op === "end"),
  );
  const prompt = recording.find((item) => item.step?.op === "send").step.text;
  const expected = recording.find(
    (item) =>
      item.frame?.method === "item/completed" && item.frame.params.item.type === "agentMessage",
  ).frame.params.item.text;
  // The pinned transport invokes AGENT_TEAM_CODEX_BIN with the literal argument "app-server".
  // In this isolated directory that is the bundled Node executable and this local recording.
  writeFileSync(
    join(job, "app-server"),
    `
    const fs = require("node:fs");
    const frames = ${JSON.stringify(recording)};
    const prompt = ${JSON.stringify(prompt)};
    const send = (body) => process.stdout.write(JSON.stringify(body) + "\\n");
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const input = JSON.parse(line);
      if (input.id === undefined) return;
      const event = frames.find(({sent}) => sent?.method === input.method);
      const result = event && frames.find(({frame}) => frame?.id === event.sent.id)?.frame.result;
      if (!result) return send({ id: input.id, error: {code: -32601, message: "Unknown replay method"} });
      send({id: input.id, result});
      if (input.method === "turn/start" && JSON.stringify(input.params.input).includes(prompt)) {
        fs.writeFileSync("receipt.json", JSON.stringify({node: process.execPath, prompt}));
        for (const {frame} of frames) if (frame?.method) send(frame);
      }
    });
  `,
  );
  return { prompt, expected };
}

async function verify() {
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  mkdirSync(env.APPDATA, { recursive: true });
  const shellTest = Boolean(process.env.YOKE_TEST_SHELL);
  if (shellTest || existsSync(join(runtime, "bin")))
    verifyNative(join(runtime, "bin"), { development: !shellTest });
  // The recorded turn deliberately replaces Codex. Check the real bundled tools separately.
  const windows = process.platform === "win32";
  const platform = windows ? "win32-x64" : "linux-x64";
  const triple = windows ? "x86_64-pc-windows-msvc" : "x86_64-unknown-linux-musl";
  for (const executable of [
    `@openai/codex-${platform}/vendor/${triple}/bin/codex`,
    `@anthropic-ai/claude-agent-sdk-${platform}/claude`,
    `@cursor/sdk-${platform}/bin/rg`,
    "@qodercn-ai/qodercn-agent-sdk/dist/_bundled/qoderclicn",
  ])
    accessSync(join(runtime, "node_modules", executable + (windows ? ".exe" : "")), constants.X_OK);
  accessSync(join(runtime, `node_modules/@roamhq/wrtc-${platform}/wrtc.node`));
  for (const dir of [center, data, job]) mkdirSync(dir);
  assert.equal(bootstrap("get").bound, false);
  const location = bootstrap(
    "set",
    "--install-dir",
    dirname(runtime),
    "--config",
    config,
    "--data-dir",
    data,
  );
  assert.equal(location.configured, false);
  assert.equal(location.data_dir, data);
  assert.equal(location.config_path, config);
  const marker = join(dirname(location.bootstrap), "desktop.json");
  const { prompt, expected } = recordedAgent();
  const combinedDir = mkdtempSync(join(root, "combined-"));
  const combined = launch(combinedDir, {
    mode: "local",
    username: "probe",
    password,
    execute: true,
  });
  const ready = await combined.next();
  assert.equal(ready.phase, "online");
  assert.equal(ready.execute, true);
  assert.equal(ready.desktop, false);
  await combined.disable(1);
  const combinedFile = join(combinedDir, "config.toml");
  const valid = readFileSync(combinedFile, "utf8");
  writeFileSync(combinedFile, "[malformed");
  await combined.disable(2, true);
  assert.equal(cli("bootstrap", "check", "--config", combinedFile, "--existing").status, 1);
  writeFileSync(combinedFile, valid);
  assert.equal(bootstrap("check", "--config", combinedFile, "--existing"), "busy");
  assert.equal(bootstrap("get").config_path, config);
  await combined.disable(3);
  await combined.close();
  assert.equal(bootstrap("check", "--config", combinedFile, "--existing"), "ok");
  const first = launch(center, { mode: "local", username: "probe", password, execute: false });
  const local = await first.next();
  assert.equal(local.phase, "online");
  assert.equal(local.execute, false);
  assert.equal(local.desktop, false);
  await first.close();
  const hash = createHash("sha256").update(token).digest("hex");
  appendFileSync(join(center, "config.toml"), `\n[nodes.${device}]\ntoken_sha256="${hash}"\n`);
  const server = launch(center, null);
  const { origin } = await server.next();
  const login = await fetch(origin + "/login", {
    method: "POST",
    body: new URLSearchParams({ username: "probe", password }),
    redirect: "manual",
    signal: timeout,
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "Local center did not accept the configured account");
  const page = await fetch(origin, { headers: { cookie }, signal: timeout });
  assert.equal(await page.text(), readFileSync(join(runtime, "webview/index.html"), "utf8"));
  verifyStudioStyles(join(runtime, "webview"));
  const wsUrl = new URL(origin);
  wsUrl.protocol = "ws:";
  panel = new WebSocket(wsUrl, { headers: { origin, cookie } });
  const send = (body) => panel.send(JSON.stringify(body));
  let workspaceId;
  let sent = false;
  let connected;
  const resumed = new Promise((resolve) => {
    connected = resolve;
  });
  let reconnecting = false;
  const completed = new Promise((resolve, reject) => {
    panel.on("error", reject);
    panel.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "error") return reject(Error(frame.message));
      if (frame.type === "hosts_update" && frame.hosts.some((host) => host.type === "local"))
        return reject(Error("A control-only center exposed local execution"));
      if (
        reconnecting &&
        frame.type === "hosts_update" &&
        frame.hosts.some((host) => host.id === device && host.connected)
      )
        connected();
      if (frame.type === "workspace_created" && frame.workspace.name === "Replay") {
        workspaceId = frame.workspace.id;
        send({
          type: "add_agent",
          workspaceId,
          name: "Recorder",
          avatar: "R",
          color: "red",
          model: "gpt-6.3-astra",
        });
      }
      if (
        !sent &&
        frame.type === "workspace_updated" &&
        frame.workspace.id === workspaceId &&
        frame.workspace.agents.some(
          (agent) => agent.name === "Recorder" && agent.model === "gpt-6.3-astra",
        )
      ) {
        sent = true;
        send({ type: "send_message", workspaceId, content: prompt, clientId: randomUUID() });
      }
      if (sent && frame.type === "message_done" && frame.workspaceId === workspaceId)
        send({ type: "load_messages", workspaceId });
      if (
        sent &&
        frame.type === "workspace_messages" &&
        frame.workspaceId === workspaceId &&
        frame.messages.some((message) => message.kind === "agent" && message.content === expected)
      )
        resolve();
      if (
        frame.type === "new_message" &&
        frame.workspaceId === workspaceId &&
        frame.message.kind === "agent" &&
        frame.message.content === expected
      )
        resolve();
    });
  });
  await once(panel, "open", { signal: timeout });
  const agent = launch(data, { mode: "join", url: origin, id: device, token });
  let status;
  do {
    status = await agent.next();
  } while (status.phase === "connecting");
  assert.equal(status.phase, "online");
  assert.equal(status.origin, origin);
  assert.equal(status.desktop, false);
  await agent.disable(4);
  const stored = bootstrap("get");
  assert.equal(stored.install_dir, dirname(runtime));
  assert.equal(stored.config_path, config);
  assert.equal(stored.data_dir, data);
  assert.equal(stored.configured, true);
  const secondInstance = cli("start");
  assert.equal(secondInstance.status, 1, "A CLI process must not start over a running sidecar");
  await agent.close();
  const prior = readFileSync(config, "utf8");
  assert.equal(bootstrap("set", "--config", config).configured, true);
  assert.equal(
    readFileSync(config, "utf8"),
    prior,
    "Reusing existing data changed the configuration",
  );
  reconnecting = true;
  const executable = process.env.YOKE_TEST_SHELL;
  let shell;
  if (executable) {
    assert.ok(existsSync(executable), "Missing installed desktop executable");
    shell = spawn(executable, ["--background", "--smoke"], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: "inherit",
    });
    children.add(shell);
  } else {
    const second = launch(data, null);
    do {
      status = await second.next();
    } while (status.phase === "connecting");
    assert.equal(status.phase, "online");
  }
  if (shell) {
    await Promise.race([
      resumed,
      once(shell, "exit", { signal: timeout }).then(([code]) => {
        throw Error("Desktop shell exited before pairing: " + code);
      }),
    ]);
  } else {
    await resumed;
  }
  send({ type: "create_workspace", hostId: device, name: "Replay", path: job });
  await completed;
  assert.deepEqual(JSON.parse(readFileSync(join(job, "receipt.json"))), { node, prompt });
  if (shell) {
    for (let i = 0; i < 150 && !existsSync(marker); i++) await delay(100);
    assert.equal(JSON.parse(readFileSync(marker, "utf8")).pid, shell.pid);
    const quit = spawn(executable, ["--quit", "--smoke"], { cwd: root, env, windowsHide: true });
    await once(quit, "exit", { signal: timeout });
    if (shell.exitCode === null) await once(shell, "exit", { signal: timeout });
    assert.equal(shell.exitCode, 0);
    assert.equal(existsSync(marker), false, "The tray PID record survived shutdown");
    children.delete(shell);
  }
  console.log("Empty PATH: local Studio, pairing, reconnect and recorded Codex turn passed.");
}

try {
  await Promise.race([
    verify(),
    once(timeout, "abort").then(() => {
      throw Error("Desktop smoke timeout");
    }),
  ]);
} finally {
  panel?.terminate();
  for (const child of [...children].reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const done = once(child, "exit");
    child.stdin?.end();
    const force = setTimeout(() => child.kill(), 6000);
    await done;
    clearTimeout(force);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
