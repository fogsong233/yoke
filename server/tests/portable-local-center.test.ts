import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import WebSocket from "ws";
import { ExecutionNode, localEndpoint, localLibraryTarget } from "../../scripts/device-runtime";
import { DeviceShares } from "../../node/src/shares";
import { LocalCenter } from "../local/center";
import { FakeHost } from "./fakes";

it("runs a portable project's worker on LocalCenter's co-located executor", async () => {
  const root = mkdtempSync(join(tmpdir(), "yoke-library-local-center-"));
  const centerDir = join(root, "center");
  const deviceDir = join(root, "device");
  const projectDir = join(deviceDir, "project");
  const workerDir = join(centerDir, "worker");
  const resources: { center?: LocalCenter; browser?: WebSocket } = {};
  let owner: ExecutionNode | undefined;
  onTestFinished(() => {
    resources.browser?.terminate();
    owner?.close();
    resources.center?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const dir of [projectDir, workerDir]) mkdirSync(dir, { recursive: true });
  const token = randomBytes(32).toString("base64url");
  const password = randomBytes(24).toString("base64url");
  writeFileSync(
    join(centerDir, "config.toml"),
    `[server]\nhost="127.0.0.1"\n[node]\nenabled=true\n[nodes.desktop]\ntoken_sha256="${createHash("sha256").update(token).digest("hex")}"\n[auth]\nusername="tester"\npassword="${password}"\nsession_secret="${randomBytes(24).toString("base64url")}"\n`,
  );
  const local = new FakeHost();
  const noop = () => {};
  const center = new LocalCenter(0, centerDir, centerDir, ({ baseDir, scope, ice, config }) => {
    const endpoint = (cwd: string, id?: string, principal?: string) =>
      localEndpoint(baseDir, cwd, scope, ice, id, principal, true);
    const target = localLibraryTarget(baseDir, local, endpoint, config, noop);
    return {
      shares: new DeviceShares(baseDir, localEndpoint),
      endpoint,
      libraryTarget: () => target,
      host: () => local,
      models: { refresh: async () => {}, close: noop },
      quota: { entries: [], noteCodex: noop, refreshIfStale: noop, invalidate: noop },
      browser: { init: async () => {}, apply: async () => {}, close: noop },
      openSurface: () => ({
        signal: () => Promise.resolve({ op: "lost" }),
        revokeDesktop: async () => {},
        announce: noop,
        close: noop,
        handle: noop,
      }),
    };
  });
  resources.center = center;
  const address = `ws://127.0.0.1:${await center.listening}`;
  writeFileSync(
    join(deviceDir, "config.toml"),
    `[server]\nenabled=false\n[node]\nportable=true\nid="desktop"\nurl="${address}/api/node"\ntoken="${token}"\n`,
  );
  owner = new ExecutionNode(deviceDir, new FakeHost(), { codexHome: join(root, "codex") });
  const origin = address.replace("ws:", "http:");
  const login = await fetch(origin + "/login", {
    method: "POST",
    body: new URLSearchParams({ username: "tester", password }),
    redirect: "manual",
  });
  const cookie = login.headers.get("Set-Cookie")?.split(";")[0];
  expect(cookie).toBeDefined();
  const browser = new WebSocket(address, { headers: { Origin: origin, Cookie: cookie! } });
  resources.browser = browser;
  const frames: {
    type: string;
    message?: string;
    workspaceId?: string;
    content?: string;
    hosts?: { id: string; connected: boolean }[];
    project?: { id: string; leadWorkspaceId: string };
    workspace?: {
      id: string;
      name: string;
      hostId: string;
      libraryHostId: string;
      agents: unknown[];
    };
  }[] = [];
  browser.on("message", (raw) =>
    frames.push(JSON.parse((raw as Buffer).toString()) as (typeof frames)[number]),
  );
  const wait = async <T>(find: () => T | undefined) => {
    let result: T | undefined;
    await vi.waitFor(
      () => {
        expect(frames.find((frame) => frame.type === "error")?.message).toBeUndefined();
        result = find();
        expect(result).toBeDefined();
      },
      { timeout: 5000 },
    );
    return result!;
  };
  const send = (body: unknown) => browser.send(JSON.stringify(body));
  await wait(() =>
    frames
      .filter((frame) => frame.hosts)
      .at(-1)
      ?.hosts?.find((host) => host.id === "desktop" && host.connected),
  );
  send({ type: "create_project", hostId: "desktop", path: projectDir, name: "Portable project" });
  const project = await wait(() => frames.find((frame) => frame.project?.leadWorkspaceId)?.project);
  send({
    type: "create_workspace",
    hostId: "local",
    projectId: project.id,
    path: workerDir,
    name: "Center worker",
  });
  const worker = await wait(
    () => frames.find((frame) => frame.workspace?.name === "Center worker")?.workspace,
  );
  expect(worker).toMatchObject({ hostId: "local", libraryHostId: "desktop" });
  send({
    type: "add_agent",
    workspaceId: worker.id,
    name: "Agent",
    model: "gpt-6.3-astra",
    avatar: "A",
    color: "blue",
  });
  await wait(() =>
    frames.find((frame) => frame.workspace?.id === worker.id && frame.workspace.agents.length),
  );
  send({
    type: "send_message",
    workspaceId: worker.id,
    content: "Local work",
    clientId: randomUUID(),
  });
  const session = await wait(() => (local.lastSession?.sent[0] ? local.lastSession : undefined));
  session.emit("event", { kind: "text_delta", content: "Reply from the center executor" });
  session.isRunning = false;
  session.emit("event", { kind: "result", content: "" });
  await wait(() =>
    frames.find(
      (frame) =>
        frame.type === "message_done" &&
        frame.workspaceId === worker.id &&
        frame.content === "Reply from the center executor",
    ),
  );
  owner.close();
  owner = undefined;
  await wait(() => local.destroyed[0]);
}, 15000);
