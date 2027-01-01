import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import WebSocket from "ws";
import { ExecutionNode, localEndpoint, localLibraryTarget } from "../../scripts/device-runtime";
import { DeviceShares } from "../../node/src/shares";
import type { HostProbeRequest } from "yoke-wire/protocol/host";
import {
  usageClientReply,
  type FingerprintProgressListener,
  type ProbeOutcome,
} from "yoke-wire/protocol/usage";
import { PROBE_RPC_TIMEOUT_MS, SYNC_RPC_TIMEOUT_MS } from "../core/usage/panel";
import { RemoteHost } from "../core/remote";
import { LocalCenter } from "../local/center";
import { FakeHost } from "./fakes";

it.each(["local", "wsl-test"])(
  "relays portable worker events and fingerprint RPCs through %s",
  async (executorId) => {
    const root = mkdtempSync(join(tmpdir(), "yoke-library-local-center-"));
    const centerDir = join(root, "center");
    const deviceDir = join(root, "device");
    const projectDir = join(deviceDir, "project");
    const executorDir = executorId === "local" ? centerDir : join(root, "executor");
    const workerDir = join(executorDir, "worker");
    const resources: { center?: LocalCenter; browser?: WebSocket } = {};
    let owner: ExecutionNode | undefined;
    let executor: ExecutionNode | undefined;
    onTestFinished(() => {
      resources.browser?.terminate();
      owner?.close();
      executor?.close();
      resources.center?.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    });
    for (const dir of [centerDir, projectDir, workerDir]) mkdirSync(dir, { recursive: true });
    const token = randomBytes(32).toString("base64url");
    const executorToken = randomBytes(32).toString("base64url");
    const password = randomBytes(24).toString("base64url");
    writeFileSync(
      join(centerDir, "config.toml"),
      `[server]\nhost="127.0.0.1"\n[node]\nenabled=true\n[nodes.desktop]\ntoken_sha256="${createHash("sha256").update(token).digest("hex")}"\n[nodes.wsl-test]\ntoken_sha256="${createHash("sha256").update(executorToken).digest("hex")}"\n[auth]\nusername="tester"\npassword="${password}"\nsession_secret="${randomBytes(24).toString("base64url")}"\n`,
    );
    let noteAborted!: () => void;
    const aborted = new Promise<void>((resolve) => {
      noteAborted = resolve;
    });
    const probe = vi.fn(
      async (
        _request: HostProbeRequest,
        signal: AbortSignal,
        onProgress?: FingerprintProgressListener,
      ): Promise<ProbeOutcome> => {
        const running = {
          kind: "probe",
          phase: "running",
          total: 3,
          completed: 0,
          elapsedMs: 10,
          samples: [],
        } as const;
        onProgress?.({ ...running, samples: [] });
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        onProgress?.({ ...running, elapsedMs: 11, samples: [] });
        noteAborted();
        return { status: "cancelled" };
      },
    );
    const sync = vi.fn(
      (
        _options: { force?: boolean },
        _signal: AbortSignal,
        onProgress?: FingerprintProgressListener,
      ) => {
        onProgress?.({
          kind: "sync",
          phase: "verifying",
          completedParts: 1,
          totalParts: 1,
          downloadedBytes: 1200,
          elapsedMs: 21,
          source: "https://fingerprints.example",
        });
        return Promise.resolve({
          status: "synced",
          builtAt: "2026-12-30",
          modelCount: 3,
          updated: true,
          source: "https://fingerprints.example/",
        } as const);
      },
    );
    const executorHost = Object.assign(new FakeHost(), {
      probeModel: probe,
      syncFingerprintData: sync,
    });
    const local = executorId === "local" ? executorHost : new FakeHost();
    const rpc = vi.spyOn(RemoteHost.prototype, "request");
    onTestFinished(() => rpc.mockRestore());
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
    owner = new ExecutionNode(deviceDir, new FakeHost(), { codexHome: join(root, "codex-owner") });
    if (executorId !== "local") {
      writeFileSync(
        join(executorDir, "config.toml"),
        `[server]\nenabled=false\n[node]\nid="${executorId}"\nurl="${address}/api/node"\ntoken="${executorToken}"\n`,
      );
      executor = new ExecutionNode(executorDir, executorHost, {
        codexHome: join(root, "codex-executor"),
      });
    }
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
        agents: { id: string; model: string }[];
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
    if (executorId !== "local")
      await wait(() =>
        frames
          .filter((frame) => frame.hosts)
          .at(-1)
          ?.hosts?.find((host) => host.id === executorId && host.connected),
      );
    send({ type: "create_project", hostId: "desktop", path: projectDir, name: "Portable project" });
    const project = await wait(
      () => frames.find((frame) => frame.project?.leadWorkspaceId)?.project,
    );
    send({
      type: "create_workspace",
      hostId: executorId,
      projectId: project.id,
      path: workerDir,
      name: "Center worker",
    });
    const worker = await wait(
      () => frames.find((frame) => frame.workspace?.name === "Center worker")?.workspace,
    );
    expect(worker).toMatchObject({ hostId: executorId, libraryHostId: "desktop" });
    send({
      type: "add_agent",
      workspaceId: worker.id,
      name: "Agent",
      model: "gpt-6.3-astra",
      avatar: "A",
      color: "blue",
    });
    const agent = await wait(
      () =>
        frames.find((frame) => frame.workspace?.id === worker.id && frame.workspace.agents.length)
          ?.workspace?.agents[0],
    );
    send({
      type: "send_message",
      workspaceId: worker.id,
      content: "Local work",
      clientId: randomUUID(),
    });
    const session = await wait(() =>
      executorHost.lastSession?.sent[0] ? executorHost.lastSession : undefined,
    );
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
    const target = { workspaceId: worker.id, agentId: agent.id };
    const reply = (type: string) =>
      frames.filter((frame) => frame.type === type).map((frame) => usageClientReply.parse(frame));
    const syncId = randomUUID();
    send({ type: "fingerprint_sync", requestId: syncId, ...target });
    const synced = await wait(() => reply("fingerprint_sync_result").at(-1));
    expect(synced).toMatchObject({ requestId: syncId, outcome: { status: "synced" } });
    expect(reply("fingerprint_progress")).toContainEqual(
      expect.objectContaining({
        requestId: syncId,
        ...target,
        phase: "verifying",
        downloadedBytes: 1200,
      }),
    );

    const requestId = randomUUID();
    send({ type: "fingerprint_run", requestId, ...target, expectedModel: agent.model });
    await wait(() =>
      reply("fingerprint_progress").find(
        (frame) => frame.type === "fingerprint_progress" && frame.requestId === requestId,
      ),
    );
    expect(reply("fingerprint_report")).toEqual([]);
    send({ type: "fingerprint_cancel", requestId });
    await aborted;
    const cancelled = await wait(() => reply("fingerprint_report").at(-1));
    expect(cancelled).toMatchObject({ requestId, ...target, outcome: { status: "cancelled" } });
    expect(
      reply("fingerprint_progress").filter(
        (frame) => frame.type === "fingerprint_progress" && frame.requestId === requestId,
      ),
    ).toHaveLength(1);
    expect(probe).toHaveBeenCalledOnce();
    const executorAgentId = probe.mock.calls[0]?.[0].agentId;
    expect(executorAgentId).toMatch(/^[a-f0-9]{64}$/);
    expect(executorAgentId).not.toBe(agent.id);
    if (executorId !== "local") {
      expect(rpc).toHaveBeenCalledWith(
        "fingerprint_rpc",
        expect.objectContaining({ type: "fingerprint_run" }),
        PROBE_RPC_TIMEOUT_MS,
      );
      expect(rpc).toHaveBeenCalledWith(
        "fingerprint_rpc",
        expect.objectContaining({ type: "fingerprint_sync" }),
        SYNC_RPC_TIMEOUT_MS,
      );
    }
    owner.close();
    owner = undefined;
    await wait(() => executorHost.destroyed[0]);
  },
  15000,
);
