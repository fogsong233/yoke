// Loopback worker for AndroidCenterProbeTest.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket as Browser } from "@cloudflare/workers-types";
import { WebSocketServer } from "ws";
import { RemoteHost } from "../core/remote";
import { Panel } from "./panel";
import { Store } from "./store";
import { database } from "./test-database";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost } from "../tests/fakes";

interface Frame {
  type: string;
  requestId?: string;
  data?: string;
  surface?: { id: string; projection?: string };
  workspace?: {
    id: string;
    name: string;
    task?: boolean;
    cwd: string;
    hostId: string;
    libraryHostId?: string;
    projectLink?: { projectId: string };
  };
  project?: { id: string; name: string; leadWorkspaceId?: string };
  messages?: { content: string }[];
  workspaceId?: string;
  content?: string;
  status?: string;
  event?: { kind: string; content: string };
}

async function probe() {
  const { db, state } = database();
  const store = new Store(state);
  const host = new RemoteHost("phone", "Android", undefined, () => panel.changed(host));
  const desktop = new RemoteHost("desktop", "Portable desktop", undefined, () =>
    panel.changed(desktop),
  );
  const devices = new Map([
    [host.id, host],
    [desktop.id, desktop],
  ]);
  const panel = new Panel(devices, store);
  const frames: Frame[] = [];
  const browser = {
    readyState: 1,
    send: (text: string) => frames.push(JSON.parse(text) as Frame),
  } as unknown as Browser;
  const send = (type: string, body: object) =>
    panel.receive(browser, JSON.stringify({ type, ...body }));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/api/node" });
  server.on("connection", (socket, request) => {
    const peer = devices.get(String(request.headers["x-agent-node"]));
    assert.ok(peer);
    assert.equal(request.headers.authorization, "Bearer " + "x".repeat(43));
    assert.equal(request.headers["x-agent-node-keepalive"], "channel-ack");
    peer.channel.attachDevice(socket, request.headers["x-agent-node-keepalive"]);
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  console.log(address.port);
  const base = await mkdtemp(join(tmpdir(), "android-portable-probe-"));
  let portable: ExecutionNode | undefined;
  async function wait(test: () => boolean) {
    for (let n = 0; n < 500; n++) {
      const error = frames.find(
        (f) => f.type === "error" || f.type === "surface_error" || f.status === "error",
      );
      if (error) assert.fail(JSON.stringify(error));
      if (test()) return;
      await sleep(20);
    }
    assert.fail(
      JSON.stringify([
        ...frames.filter((frame) => frame.type.startsWith("surface_")).slice(-6),
        ...frames.slice(-6),
      ]),
    );
  }
  try {
    await wait(() => host.connected);
    assert.ok(host.getInfo().taskChat && host.getInfo().codexOnly);
    panel.connect(browser);
    const model = "gpt-6.3-astra";
    const settings = await host.request<{ version: string }>("settings", {});
    const projects = { model, effort: "medium" };
    await host.request("settings", {
      body: {
        version: settings.version,
        changes: [{ section: "projects", values: projects }],
      },
    });
    await wait(() => host.getInfo().projects.model === model);
    const updated = await host.request<{ groups: { values: object }[] }>("settings", {});
    assert.deepEqual(updated.groups[0].values, projects);
    await send("create_task", { hostId: host.id, name: "Conversation", model });
    const task = frames.find((f) => f.type === "workspace_created" && f.workspace?.task)?.workspace;
    assert.ok(task);
    await send("create_project", { hostId: host.id, name: "Phone", path: "~/Project" });
    const lead = frames.find(
      (f) => f.type === "workspace_created" && !f.workspace?.task,
    )?.workspace;
    assert.ok(lead, JSON.stringify(frames.slice(-3)));
    const reply = (workspaceId: string, content: string) =>
      send("send_message", { workspaceId, content });
    const delta = (text: string) =>
      frames.some((f) => f.event?.kind === "text_delta" && f.event.content === text);
    const done = (workspace: string, text: string) =>
      frames.some(
        (f) =>
          f.type === "message_done" &&
          f.workspaceId === workspace &&
          f.content === text &&
          f.status === "done",
      );
    await reply(task.id, "first");
    await reply(lead.id, "panel");
    await wait(() => done(task.id, "first reply") && done(lead.id, "panel reply"));
    assert.ok(delta("first") && delta("panel"));
    assert.ok([...store.messages(task.id)].some((m) => m.content === "first reply"));
    const file = await host.request<{ content: string }>("file", {
      op: "/api/file",
      cwd: panel.resource(lead.id, false)?.cwd,
      query: { path: "probe.txt" },
    });
    assert.equal(file.content, "from phone");
    await reply(task.id, "wait");
    await wait(() => delta("wait"));
    await reply(task.id, "steer");
    await wait(() => done(task.id, "steered reply"));
    await reply(task.id, "interrupt");
    await wait(() => delta("interrupt"));
    await send("interrupt", { workspaceId: task.id });
    await wait(() =>
      frames.some((f) => f.type === "message_done" && f.content?.startsWith("interrupt")),
    );
    await reply(task.id, "abort");
    await wait(() => delta("abort"));
    await send("abort", { workspaceId: task.id });
    await reply(task.id, "after");
    await wait(() => done(task.id, "after reply"));
    const target = { hostId: host.id, surfaceId: "android:screen" };
    await send("surface_watch", { ...target, tier: "server", requestId: "screen-watch" });
    await wait(() =>
      frames.some(
        (f) =>
          f.type === "surface_state" &&
          f.surface?.id === "android:screen" &&
          f.surface?.projection === "active",
      ),
    );
    await send("surface_snapshot", { ...target, requestId: "first-frame" });
    await wait(() =>
      frames.some(
        (f) => f.type === "surface_frame" && f.requestId === "first-frame" && Boolean(f.data),
      ),
    );
    await send("surface_unwatch", target);

    // Exercise a real Android execution channel when the conversation record
    // and project board are held by the portable desktop.
    process.env.VITEST = "1";
    await writeFile(
      join(base, "config.toml"),
      `[server]\nenabled=false\n[node]\nportable=true\nid="desktop"\nurl="ws://127.0.0.1:${address.port}/api/node"\ntoken="${"x".repeat(43)}"\n`,
    );
    class TaskHost extends FakeHost {
      override getInfo() {
        return { ...super.getInfo(), taskChat: true };
      }
    }
    portable = new ExecutionNode(base, new TaskHost());
    await wait(() => desktop.connected);
    await send("create_task", { name: "Desktop conversation", hostId: desktop.id, model });
    const desktopTask = frames.find((f) => f.workspace?.name === "Desktop conversation")?.workspace;
    assert.ok(desktopTask);
    await send("promote_task", { workspaceId: desktopTask.id, name: "Portable project" });
    const project = frames.find(
      (f) => f.project?.name === "Portable project" && f.project.leadWorkspaceId,
    )?.project;
    assert.ok(project);
    await send("create_task", {
      name: "Android worker",
      hostId: host.id,
      model,
      projectId: project.id,
    });
    const worker = frames.find((f) => f.workspace?.name === "Android worker")?.workspace;
    assert.ok(worker);
    assert.equal(worker.libraryHostId, desktop.id);
    assert.equal(worker.hostId, host.id);
    assert.equal(worker.projectLink?.projectId, project.id);
    await reply(worker.id, "portable worker");
    await wait(() => done(worker.id, "portable worker reply"));
    await send("load_messages", { workspaceId: worker.id });
    assert.ok(
      frames
        .find((f) => f.type === "workspace_messages" && f.workspaceId === worker.id)
        ?.messages?.some((message) => message.content === "portable worker reply"),
    );
    console.log("PASS");
  } finally {
    portable?.close();
    panel.disconnect(browser);
    host.channel.close();
    desktop.channel.close();
    server.close();
    db.close();
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
  }
}

void probe().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
