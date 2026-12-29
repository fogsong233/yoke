// Started only by AndroidCenterProbeTest. No external services or credentials.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";
import type { WebSocket as Browser } from "@cloudflare/workers-types";
import { WebSocketServer } from "ws";
import { RemoteHost } from "../core/remote";
import { Panel } from "./panel";
import { Store } from "./store";
import { database } from "./test-database";

interface Frame {
  type: string;
  requestId?: string;
  data?: string;
  surface?: { id: string; projection?: string };
  workspace?: { id: string; task?: boolean; cwd: string };
  workspaceId?: string;
  content?: string;
  status?: string;
  event?: { kind: string; content: string };
}

async function probe() {
  const { db, state } = database();
  const store = new Store(state);
  const host = new RemoteHost("phone", "Android", undefined, () => panel.changed(host));
  const panel = new Panel(new Map([[host.id, host]]), store);
  const frames: Frame[] = [];
  const browser = {
    readyState: 1,
    send: (text: string) => frames.push(JSON.parse(text) as Frame),
  } as unknown as Browser;
  const send = (type: string, body: object) =>
    panel.receive(browser, JSON.stringify({ type, ...body }));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/api/node" });
  server.on("connection", (socket, request) => {
    assert.equal(request.headers["x-agent-node"], host.id);
    assert.equal(request.headers.authorization, "Bearer " + "x".repeat(43));
    assert.equal(request.headers["x-agent-node-keepalive"], "channel-ack");
    host.channel.attachDevice(socket, request.headers["x-agent-node-keepalive"]);
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  console.log(address.port);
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
    console.log("PASS");
  } finally {
    panel.disconnect(browser);
    host.channel.close();
    server.close();
    db.close();
  }
}

void probe().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
