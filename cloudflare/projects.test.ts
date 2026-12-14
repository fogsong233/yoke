import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
import { ExecutionNode } from "../service/src/session/node";
import { FakeHost, type FakeSession } from "../service/tests/unit/fakes";

type Wrangler = {
  unstable_dev(
    entry: string,
    options: Record<string, unknown>,
  ): Promise<{ port: number; stop(): Promise<void> }>;
};
type Frame = {
  type: string;
  project?: { id: string; name: string };
  workspace?: {
    id: string;
    hostId: string;
    name: string;
    projectLink?: { role: string; projectId: string; unreported?: boolean };
  };
  hosts?: { connected: boolean }[];
  workspaceId?: string;
  workspaces?: NonNullable<Frame["workspace"]>[];
  projects?: { id: string; leadWorkspaceId: string; hostId: string; root: string; name: string }[];
  message?: { content: string };
};
const key = () => randomBytes(32).toString("base64url");
const wait = async (check: () => boolean) => {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail(check.toString());
};
const tool = (session: FakeSession, name: string) =>
  session.panelTools?.tools.find((t) => t.name === name);
function call(session: FakeSession, name: string, args: Record<string, unknown> = {}) {
  const t = tool(session, name);
  assert.ok(t, name);
  return t.handler(args);
}
void test("Cloudflare cross-device projects retain report boundaries and shared boards", async (t) => {
  process.env.VITEST = "1";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const root = await mkdtemp(join(tmpdir(), "cf-projects-"));
  const load = createRequire(__filename);
  const wrangler = load(
    load.resolve("wrangler", { paths: process.env.PATH?.split(delimiter) }),
  ) as Wrangler;
  const tokens = { alpha: key(), beta: key() };
  const password = key();
  const vars = {
    LOCAL_EPHEMERAL_BOARD: "1",
    PANEL_TOKEN: password,
    NODE_HASHES: JSON.stringify(
      Object.fromEntries(
        Object.entries(tokens).map(([id, v]) => [id, createHash("sha256").update(v).digest("hex")]),
      ),
    ),
  };
  const start = () =>
    wrangler.unstable_dev("cloudflare/worker.ts", {
      config: "cloudflare/wrangler.jsonc",
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      local: true,
      persist: true,
      persistTo: join(root, "storage"),
      logLevel: "error",
      vars,
      envFiles: [],
      experimental: {
        disableDevRegistry: true,
        disableExperimentalWarning: true,
        watch: false,
        showInteractiveDevSession: false,
      },
    });
  let worker = await start();
  let address = "127.0.0.1:" + worker.port;
  const headers = { Authorization: "Basic " + Buffer.from("panel:" + password).toString("base64") };
  const open = () => new WebSocket("ws://" + address, { headers, origin: "http://" + address });
  let ui = open();
  const nodes: ExecutionNode[] = [];
  t.after(async () => {
    for (const node of nodes) node.close();
    ui.terminate();
    await worker.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const frames: Frame[] = [];
  const listen = () =>
    ui.on("message", (data) => {
      const f = JSON.parse((data as Buffer).toString()) as Frame;
      if (f.type === "error") console.error(f);
      frames.push(f);
    });
  listen();
  const restart = async () => {
    assert.deepEqual(
      frames.filter((f) => f.type === "error"),
      [],
    );
    for (const node of nodes.splice(0)) node.close();
    ui.terminate();
    await worker.stop();
    worker = await start();
    address = "127.0.0.1:" + worker.port;
    frames.length = 0;
    ui = open();
    listen();
    await wait(() => frames[0]?.type === "init");
  };
  const send = (type: string, body: object) => ui.send(JSON.stringify({ type, ...body }));
  await once(ui, "open");
  const attach = async (id: keyof typeof tokens) => {
    const dir = join(root, id);
    await mkdir(dir);
    await writeFile(
      join(dir, "config.toml"),
      '[server]\nenabled=false\n[node]\nid="' +
        id +
        '"\nurl="ws://' +
        address +
        '/api/node"\ntoken="' +
        tokens[id] +
        '"\n',
    );
    const host = new FakeHost();
    nodes.push(new ExecutionNode(dir, host));
    return host;
  };
  const alpha = await attach("alpha"),
    beta = await attach("beta");
  await wait(() => frames.some((f) => f.hosts?.length === 2 && f.hosts.every((h) => h.connected)));
  send("create_project", { hostId: "alpha", path: root, name: "Cloud" });
  await wait(() => !!alpha.lastSession?.panelTools && frames.some((f) => !!f.project));
  const lead = alpha.lastSession!;
  assert.equal(lead.panelTools?.workerReporting, undefined);
  const project = frames.find((f) => f.project)?.project;
  assert.ok(project);
  assert.equal(
    await call(lead, "project_notes", { file: "sub/info.md", content: "shared" }),
    "Saved",
  );
  await assert.rejects(call(lead, "project_notes", { file: "../escape.md", content: "bad" }));
  await call(lead, "write_objective", {
    id: "test/cloud",
    title: "Device test",
    goal: "Share work",
  });
  assert.match(await call(lead, "list_objectives"), /Device test/);
  await call(lead, "write_issue_group", { module: "team", title: "Team" });
  await call(lead, "write_issues", { issues: [{ module: "team", text: "Shared issue" }] });
  assert.match(await call(lead, "list_issues"), /Shared issue/);
  const started = await call(lead, "start_session", {
    title: "Across",
    host_id: "beta",
    cwd: root,
    task: "Remote job",
    objective_id: "test/cloud",
  });
  assert.match(started, /Started session/);
  await wait(
    () => !!beta.lastSession?.sent.length && frames.some((f) => f.workspace?.name === "Across"),
  );
  const workerSession = beta.lastSession!;
  const w = frames.find((f) => f.workspace?.name === "Across")!.workspace!;
  assert.equal(w.hostId, "beta");
  assert.equal(w.projectLink?.projectId, project.id);
  assert.equal(workerSession.panelTools?.workerReporting, true);
  assert.deepEqual(workerSession.sent, ["[From the project lead]\n\nRemote job"]);
  assert.equal(tool(workerSession, "start_session"), undefined);
  assert.equal(await call(workerSession, "project_notes", { file: "sub/info.md" }), "shared");
  assert.match(await call(workerSession, "list_issues"), /Shared issue/);
  assert.match(await call(workerSession, "current_task"), /Remote job/);
  const stale = tool(workerSession, "report_progress")!;
  await call(workerSession, "report_progress", { text: "From beta" });
  await wait(() => !!lead.sent.length);
  assert.match(lead.sent[0], /From beta/);
  const revokeDuringWrite = async (reopen: boolean) => {
    const betaNode = nodes[1];
    const original = betaNode["handle"].bind(betaNode);
    let pending = false;
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    betaNode["handle"] = (method, data) => {
      if (method !== "head") return original(method, data);
      pending = true;
      return gate;
    };
    const late = reopen
      ? call(workerSession, "write_objective", { id: "test/cloud", context: "revoked context" })
      : call(workerSession, "write_issues", {
          issues: [{ module: "team", text: "revoked write" }],
        });
    await wait(() => pending);
    send("set_reporting", { workspaceId: w.id, reports: false });
    await wait(() => workerSession.panelTools?.workerReporting === false);
    if (reopen) {
      send("set_reporting", { workspaceId: w.id, reports: true });
      await wait(() => workerSession.panelTools?.workerReporting === true);
    }
    unblock();
    betaNode["handle"] = original;
    await assert.rejects(late, /report|permission/i);
  };
  await revokeDuringWrite(false);
  assert.doesNotMatch(await call(lead, "list_issues"), /revoked write/);
  assert.equal(tool(workerSession, "finish_task"), undefined);
  await assert.rejects(stale.handler({ text: "forbidden" }), /Tool unavailable/);
  await call(workerSession, "project_notes", { file: "sub/info.md", content: "forbidden" });
  assert.equal(await call(lead, "project_notes", { file: "sub/info.md" }), "shared");
  send("set_reporting", { workspaceId: w.id, reports: true });
  await wait(() => workerSession.panelTools?.workerReporting === true);
  await revokeDuringWrite(true);
  assert.doesNotMatch(await call(lead, "read_objective", { id: "test/cloud" }), /revoked context/);
  await call(workerSession, "finish_task", { summary: "Reported" });
  await wait(() => frames.some((f) => f.message?.content?.includes("Reported") === true));
  assert.ok(!JSON.stringify(frames).includes("forbidden"));
  const assigned = await call(lead, "start_session", {
    title: "Isolated",
    cwd: root,
    task: "Only mine",
    isolated: true,
  });
  assert.match(assigned, /Started session/);
  await wait(() => alpha.lastSession !== lead && !!alpha.lastSession?.panelTools);
  const isolated = alpha.lastSession!;
  assert.deepEqual(isolated.panelTools!.tools.map((t) => t.name).sort(), [
    "current_task",
    "finish_task",
    "report_progress",
  ]);
  assert.doesNotMatch(await call(isolated, "current_task"), /Shared issue|Device test/);
  send("create_workspace", { hostId: "beta", path: root, name: "Own", projectName: "Other" });
  await wait(() => frames.some((f) => f.workspace?.name === "Own"));
  const own = frames.find((f) => f.workspace?.name === "Own")!.workspace!;
  assert.notEqual(own.projectLink?.projectId, project.id);
  assert.equal(own.projectLink?.unreported, true);
  send("archive_project", { projectId: own.projectLink.projectId, archived: true });
  await wait(() => frames.some((f) => f.type === "workspace_archived" && f.workspaceId === own.id));
  send("unarchive_workspace", { workspaceId: own.id });
  await wait(() =>
    frames.some((f) => f.type === "workspace_unarchived" && f.workspaceId === own.id),
  );
  send("rename_project", { projectId: project.id, name: "Renamed" });
  await wait(() => frames.some((f) => f.project?.name === "Renamed"));
  send("delete_project", { projectId: project.id });
  await wait(() => workerSession.panelTools === null);
  await assert.rejects(stale.handler({ text: "gone" }), /Tool unavailable/);
  await restart();
  const init = frames[0];
  assert.deepEqual(
    init.projects!.map((p) => p.id),
    [own.projectLink.projectId],
  );
  const retained = init.projects![0];
  assert.equal(retained.hostId, "beta");
  assert.equal(retained.name, "Other");
  assert.ok(
    init.workspaces!.some(
      (s) => s.id === retained.leadWorkspaceId && s.projectLink?.role === "lead",
    ),
  );
  const detached = init.workspaces!.find((s) => s.id === w.id);
  assert.ok(detached);
  assert.equal(detached.projectLink, undefined);
  assert.deepEqual(
    frames.filter((f) => f.type === "error"),
    [],
  );
});
