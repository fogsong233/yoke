import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { startLocalWorker } from "./test-worker";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database } from "./test-database";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import WebSocket from "ws";
import { ExecutionNode } from "../../scripts/device-runtime";
import { FakeHost, type FakeSession } from "../tests/fakes";
import { ProjectData } from "./project-store";
import { IssueBoard } from "../core/project/issue-board";
import { Workspace } from "../core/workspace/workspace";
import { RemoteHost } from "../core/remote";
import { Panel } from "./panel";
import { Store } from "./store";

type Frame = {
  type: string;
  project?: { id: string; name: string };
  workspace?: {
    id: string;
    hostId: string;
    name: string;
    task?: true;
    agents: { id: string; name: string }[];
    archivedAt?: number | null;
    projectLink?: { role: string; projectId: string; unreported?: boolean };
  };
  hosts?: { id: string; connected: boolean; shares?: { id: string; version: string }[] }[];
  state?: string;
  requestId?: number;
  runs?: {
    device: string;
    status: string;
    result: { files: { path: string; revision: string }[] };
  }[];
  workspaceId?: string;
  workspaces?: NonNullable<Frame["workspace"]>[];
  projects?: {
    id: string;
    leadWorkspaceId: string;
    hostId: string;
    root: string;
    name: string;
    archivedAt?: number | null;
    objectives: { id: string; title: string }[];
  }[];
  issues?: Record<string, { id: string; issues: { id: string; text: string }[] }[]>;
  projectId?: string;
  agent?: { id: string; name: string };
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
  const tokens = { alpha: key(), beta: key() };
  const password = key();
  const vars = {
    PANEL_TOKEN: password,
    AGENT_TEAM_STUN: "",
    NODE_HASHES: JSON.stringify(
      Object.fromEntries(
        Object.entries(tokens).map(([id, v]) => [id, createHash("sha256").update(v).digest("hex")]),
      ),
    ),
  };
  const start = () =>
    startLocalWorker("server/cloudflare/worker.ts", {
      config: "server/cloudflare/wrangler.jsonc",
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
  const attach = async (id: keyof typeof tokens, books?: string) => {
    const dir = join(root, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "config.toml"),
      '[server]\nenabled=false\n[node]\nid="' +
        id +
        '"\nurl="ws://' +
        address +
        '/api/node"\ntoken="' +
        tokens[id] +
        '"\n' +
        (books ? "[node.shares.books]\npath=" + JSON.stringify(books) : ""),
    );
    class TrackedHost extends FakeHost {
      override getInfo() {
        return { ...super.getInfo(), taskChat: true };
      }
      readonly sessions = new Map<string, FakeSession>();
      override restoreSession(...args: Parameters<FakeHost["restoreSession"]>) {
        const result = super.restoreSession(...args);
        this.sessions.set(args[0], this.lastSession!);
        return result;
      }
    }
    const host = new TrackedHost();
    nodes.push(new ExecutionNode(dir, host));
    return host;
  };
  const alpha = await attach("alpha"),
    beta = await attach("beta");
  await wait(() => frames.some((f) => f.hosts?.length === 2 && f.hosts.every((h) => h.connected)));
  send("create_project", { hostId: "alpha", path: root, name: "Cloud" });
  await wait(() => !!alpha.lastSession?.panelTools && frames.some((f) => !!f.project));
  const lead = alpha.lastSession!;
  assert.match(tool(lead, "query_history")!.description, /read-only SELECT/);
  assert.match(tool(lead, "search_history")!.description, /RE2/);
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
  const bytes = randomBytes(265000);
  await writeFile(join(root, "payload.bin"), bytes);
  const receipt = JSON.parse(
    await call(lead, "send_file", { session_id: w.id, path: "payload.bin" }),
  ) as { path: string; size: number; sha256: string; to: string };
  assert.equal(receipt.to, w.id);
  assert.match(receipt.path, /^\.yoke\/inbox\/[0-9a-f-]{36}\/payload\.bin$/);
  assert.equal(receipt.size, bytes.length);
  assert.equal(receipt.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual(await readFile(join(root, receipt.path)), bytes);
  assert.equal(workerSession.sent.length, 1);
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
  const retainedLead = init.workspaces!.find((s) => s.id === retained.leadWorkspaceId)!;
  const leadId = retainedLead.agents[0].id;
  const restoredBeta = await attach("beta");
  await wait(() => !!restoredBeta.sessions.get(leadId)?.panelTools);
  const restoredLead = restoredBeta.sessions.get(leadId)!;
  const note = () =>
    fetch("http://" + address + "/api/file?project=" + retained.id + "&path=notes/sub/info.md", {
      headers,
    });
  assert.equal((await note()).status, 404);
  send("create_workspace", { hostId: "beta", name: "Again", path: root });
  await wait(() => frames.some((f) => f.workspace?.name === "Again"));
  const again = frames.find((f) => f.workspace?.name === "Again")!.workspace!;
  assert.equal(again.projectLink?.projectId, retained.id);
  assert.equal(
    frames.filter(
      (f) => f.type === "workspace_created" && f.workspace?.projectLink?.role === "lead",
    ).length,
    0,
  );
  send("add_agent", { workspaceId: again.id, name: "Reader", model: "claude-opus-5-5" });
  await wait(() => frames.some((f) => f.agent?.name === "Reader"));
  const readerId = frames.find((f) => f.agent?.name === "Reader")!.agent!.id;
  await wait(() => !!restoredBeta.sessions.get(readerId)?.panelTools);
  const reader = restoredBeta.sessions.get(readerId)!;
  assert.equal(reader.panelTools?.workerReporting, false);
  assert.equal(tool(reader, "write_issues"), undefined);
  send("rename_project", { projectId: retained.id, name: "Renamed beta" });
  await wait(() => frames.some((f) => f.project?.name === "Renamed beta"));
  await call(restoredLead, "write_objective", {
    id: "test/keep",
    title: "Retained objective",
    goal: "Keep the board",
  });
  await call(restoredLead, "write_issue_group", { module: "team", title: "Team" });
  await call(restoredLead, "write_issues", {
    issues: [{ module: "team", text: "Retained issue" }],
  });
  const allocate = async (session: FakeSession, text: string) => {
    const response = await call(session, "write_issues", { issues: [{ module: "team", text }] });
    const match = response.match(/\b\d\d-\d\d#\d+\b/);
    assert.ok(match, response);
    return match[0];
  };
  const closed = await allocate(restoredLead, "Resolved before restart");
  await call(restoredLead, "close_issues", { ids: [closed], fixed_by: "Regression fixture" });
  assert.doesNotMatch(await call(restoredLead, "list_issues"), /Resolved before restart/);
  const noteContent = "界".repeat(200000) + " Persistent 记录";
  assert.equal(
    await call(restoredLead, "project_notes", { file: "sub/info.md", content: noteContent }),
    "Saved",
  );
  assert.equal(
    await call(reader, "project_notes", { file: "sub/info.md", content: "not permitted" }),
    noteContent,
  );
  assert.match(await call(reader, "list_issues"), /Retained issue/);
  assert.match(await call(reader, "list_objectives"), /Retained objective/);
  assert.equal((await note()).status, 200);
  send("archive_project", { projectId: retained.id, archived: true });
  await wait(() =>
    frames.some((f) => f.type === "workspace_archived" && f.workspaceId === again.id),
  );
  await restart();
  const offline = frames[0];
  const saved = offline.projects![0];
  assert.equal(offline.projects!.length, 1);
  assert.equal(saved.id, retained.id);
  assert.equal(saved.leadWorkspaceId, retained.leadWorkspaceId);
  assert.equal(saved.name, "Renamed beta");
  assert.equal(saved.hostId, retained.hostId);
  assert.equal(saved.root, retained.root);
  assert.ok(saved.archivedAt);
  assert.ok(offline.workspaces!.find((s) => s.id === again.id)?.archivedAt);
  await t.test("restores objectives in offline init", () => {
    assert.deepEqual(
      saved.objectives.map((o) => o.id),
      ["test/keep"],
    );
  });
  await t.test("restores issues in offline init", () => {
    assert.deepEqual(
      offline.issues?.[saved.id]?.[0]?.issues.map((issue) => issue.text),
      ["Retained issue"],
    );
  });
  await t.test("serves shared notes offline after restart", async () => {
    const response = await note();
    assert.equal(response.status, 200);
    const result = (await response.json()) as { content: string };
    assert.equal(result.content.length, noteContent.length);
    assert.ok(result.content === noteContent);
  });
  const after = await attach("beta");
  await wait(
    () => !!after.sessions.get(readerId)?.panelTools && !!after.sessions.get(leadId)?.panelTools,
  );
  const readOnly = after.sessions.get(readerId)!;
  assert.equal(readOnly.panelTools?.workerReporting, false);
  assert.equal(tool(readOnly, "finish_task"), undefined);
  assert.equal(tool(readOnly, "write_objective"), undefined);
  await t.test("shares restored project memory with read-only members", async () => {
    assert.match(await call(readOnly, "list_objectives"), /Retained objective/);
    assert.match(await call(readOnly, "list_issues"), /Retained issue/);
    assert.equal(
      await call(readOnly, "project_notes", { file: "sub/info.md", content: "blocked" }),
      noteContent,
    );
  });
  await t.test("does not reissue a closed issue id across restart", async () => {
    const newLead = after.sessions.get(leadId)!;
    const created = await allocate(newLead, "Created after restart");
    assert.notEqual(created, closed);
  });
  send("unarchive_workspace", { workspaceId: own.id });
  await wait(() =>
    frames.some((f) => f.type === "workspace_unarchived" && f.workspaceId === own.id),
  );
  send("purge_archived", { projectId: saved.id });
  await wait(() =>
    frames.some((f) => f.type === "workspace_deleted" && f.workspaceId === again.id),
  );
  send("delete_project", { projectId: saved.id });
  await wait(() => frames.some((f) => f.type === "project_deleted" && f.projectId === saved.id));
  await restart();
  assert.deepEqual(frames[0].projects, []);
  assert.deepEqual(frames[0].issues, {});
  assert.equal((await note()).status, 404);
  const remaining = frames[0].workspaces!;
  for (const deleted of [again.id, saved.leadWorkspaceId])
    assert.equal(
      remaining.some((s) => s.id === deleted),
      false,
    );
  assert.ok(remaining.some((s) => s.id === w.id && !s.projectLink));
  assert.ok(remaining.some((s) => s.id === own.id && !s.projectLink && !s.archivedAt));
  assert.deepEqual(
    frames.filter((f) => f.type === "error"),
    [],
  );
  await t.test(
    "preserves promoted tasks and cross-device workers across a cold start",
    async () => {
      const device = await attach("alpha");
      await wait(() => frames.some((f) => f.hosts?.some((h) => h.connected)));
      const create = {
        hostId: "alpha",
        name: "Conversation",
        model: "claude-opus-5-5",
        effort: "medium",
      };
      send("create_task", create);
      await wait(() => frames.some((f) => f.workspace?.name === create.name));
      const task = frames.find((f) => f.workspace?.name === create.name)!.workspace!;
      assert.equal(task.task, true);
      assert.equal(task.projectLink, undefined);
      await wait(() => device.sessions.has(task.agents[0].id));
      const agent = device.sessions.get(task.agents[0].id)!;
      assert.equal(agent.getState().config.task, true);
      assert.equal(agent.getState().config.effort, "medium");
      assert.equal(Boolean(agent.panelTools), false);
      const promotion = { workspaceId: task.id, name: "Study" };
      send("promote_task", promotion);
      send("promote_task", promotion);
      await wait(() => frames.some((f) => f.project?.name === "Study") && !!agent.panelTools);
      const project = frames.find((f) => f.project?.name === "Study")!.project!;
      assert.ok(agent.panelTools?.tools.some((t) => t.name === "start_task"));
      assert.ok(!agent.panelTools?.tools.some((t) => t.name === "search_history"));
      await call(agent, "project_notes", { file: "readme.md", content: "Shared task note" });
      const taskFile = (path: string) =>
        fetch(
          "http://" +
            address +
            "/api/file?project=" +
            project.id +
            "&path=" +
            encodeURIComponent(path),
          { headers },
        );
      assert.equal((await taskFile(".")).status, 404);
      assert.equal((await taskFile("notes/../config.toml")).status, 404);
      send("create_task", { ...create, name: "Worker", projectId: project.id });
      await wait(() => frames.some((f) => f.workspace?.name === "Worker"));
      await assert.rejects(
        call(agent, "start_task", { name: "Offline", prompt: "Only on beta", host_id: "beta" }),
      );
      assert.ok(!frames.some((f) => f.workspace?.name === "Offline"));
      const remote = await attach("beta");
      await wait(() => frames.some((f) => f.hosts?.some((h) => h.id === "beta" && h.connected)));
      assert.match(await call(agent, "list_devices"), /beta/);
      const remoteWorker = async (name: string) => {
        const find = () => frames.find((f) => f.workspace?.name === name)?.workspace;
        await wait(() => !!find() || frames.some((f) => f.type === "error"));
        assert.deepEqual(
          frames.filter((f) => f.type === "error"),
          [],
        );
        const workspace = find()!;
        assert.equal(workspace.hostId, "beta");
        assert.equal(workspace.projectLink?.projectId, project.id);
        const id = workspace.agents[0].id;
        await wait(() => !!remote.sessions.get(id)?.panelTools);
        assert.ok(!device.sessions.has(id));
        const session = remote.sessions.get(id)!;
        assert.equal(session.getState().config.task, true);
        for (const toolName of [
          "start_session",
          "start_task",
          "list_devices",
          "send_file",
          "read_session",
        ])
          assert.equal(tool(session, toolName), undefined);
        return { workspace, session };
      };
      send("create_task", { ...create, name: "Private", hostId: "beta", projectId: project.id });
      const manual = await remoteWorker("Private");
      assert.equal(manual.workspace.projectLink?.unreported, true);
      assert.equal(tool(manual.session, "report_progress"), undefined);
      assert.deepEqual(manual.session.sent, []);
      await call(agent, "start_task", {
        name: "Delegated",
        prompt: "Only the assignment",
        host_id: "beta",
      });
      const delegated = await remoteWorker("Delegated");
      await wait(() => !!delegated.session.sent.length);
      assert.deepEqual(delegated.session.sent, ["[From the project lead]\n\nOnly the assignment"]);
      assert.equal(delegated.session.panelTools?.workerReporting, true);
      assert.ok(tool(delegated.session, "report_progress"));
      const listing = await call(agent, "list_tasks");
      assert.match(listing, /Delegated/);
      assert.match(listing, /beta/);
      assert.doesNotMatch(listing, /Private/);
      await restart();
      assert.equal(frames[0].projects!.length, 1);
      assert.equal(frames[0].projects![0].leadWorkspaceId, task.id);
      assert.equal(
        ((await (await taskFile("notes/readme.md")).json()) as { content: string }).content,
        "Shared task note",
      );
      const tasks = frames[0].workspaces!.filter((w) => w.task);
      assert.equal(tasks.length, 4);
      for (const { workspace } of [manual, delegated]) {
        const restored = tasks.find((w) => w.id === workspace.id)!;
        assert.equal(restored.hostId, "beta");
        assert.deepEqual(restored.projectLink, workspace.projectLink);
      }
      assert.deepEqual(tasks.find((w) => w.id === task.id)?.projectLink, {
        role: "lead",
        projectId: project.id,
      });
      assert.deepEqual(tasks.find((w) => w.name === "Worker")?.projectLink, {
        role: "worker",
        projectId: project.id,
        unreported: true,
      });
    },
  );

  await t.test(
    "authorizes one metadata search on a second device through the browser socket",
    async () => {
      const folder = join(root, "shelf");
      await mkdir(folder);
      await writeFile(join(folder, "guide.pdf"), "private book text");
      const sender = await attach("alpha");
      const recipient = await attach("beta", folder);
      const share = () =>
        frames.flatMap((f) => f.hosts ?? []).find((h) => h.id === "beta" && h.shares?.length)
          ?.shares?.[0];
      await wait(() => !!share());
      send("create_task", { hostId: "alpha", model: "claude-opus-5-5", name: "Find a book" });
      const created = () => frames.find((f) => f.workspace?.name === "Find a book")?.workspace;
      await wait(() => !!created() && sender.sessions.has(created()!.agents[0].id));
      const { id: workspaceId, agents } = created()!;
      const agentId = agents[0].id;
      const session = sender.sessions.get(agentId)!;
      const restored = frames[0]
        .workspaces!.filter((w) => w.hostId === "beta" && !w.archivedAt)
        .flatMap((w) => w.agents.map((a) => a.id));
      await wait(() => restored.every((id) => recipient.sessions.has(id)));
      const before = recipient.lastSession;
      const progress = () =>
        frames.filter((f) => f.type === "task_search_status" && f.requestId === 7);
      send("grant_task_search", {
        requestId: 7,
        workspaceId,
        agentId,
        targets: [{ device: "beta", share: "books", version: share()!.version }],
      });
      await wait(
        () => progress().some((f) => f.state === "ready") && !!tool(session, "find_files"),
      );
      const find = tool(session, "find_files")!;
      send("send_message", { workspaceId, content: "Find a guide" });
      await wait(() => session.isRunning);
      const response = await find.handler({ name: "guide" });
      assert.match(response, /guide\.pdf/);
      assert.doesNotMatch(response, /revision|private book text|shelf/);
      await wait(() => progress().some((f) => f.state === "done"));
      const runs = progress().find((f) => f.state === "done")!.runs!;
      assert.equal(runs.length, 1);
      assert.equal(runs[0].device, "beta");
      assert.equal(runs[0].result.files[0].path, "guide.pdf");
      assert.match(runs[0].result.files[0].revision, /^[0-9a-f]{64}$/);
      assert.equal(recipient.lastSession, before);
      assert.deepEqual([...recipient.sessions.keys()].sort(), restored.sort());
      for (const existing of recipient.sessions.values()) assert.deepEqual(existing.sent, []);
      await assert.rejects(async () => find.handler({ name: "guide" }));
      send("cancel_task_search", {});
      await wait(
        () => !tool(session, "find_files") && progress().some((f) => f.state === "closed"),
      );
      assert.deepEqual(
        progress().map((f) => f.state),
        ["ready", "searching", "done", "closed"],
      );
    },
  );
});

void test("only a new project requests directory creation on its device", async (t) => {
  const { state } = database(t);
  const host = new RemoteHost("phone", "Phone", undefined, () => {});
  Object.defineProperty(host, "connected", { value: true });
  const requests: unknown[] = [];
  t.mock.method(host, "request", (method: string, data: unknown) => {
    assert.equal(method, "resolve");
    requests.push(data);
    return Promise.resolve({ cwd: "/project", root: null });
  });
  const panel = new Panel(new Map([[host.id, host]]), new Store(state));
  for (const type of ["create_project", "create_workspace"]) {
    await panel.projects.handle({ type, path: "/project", hostId: host.id }, () => true);
  }
  assert.deepEqual(requests, [{ cwd: "/project", createIfMissing: true }, { cwd: "/project" }]);
});

void test("does not route a promoted project into another device's empty portable library", async (t) => {
  const { state } = database(t);
  const devices = ["alpha", "beta"].map((id) => {
    const host = new RemoteHost(id, id, undefined, () => {});
    Object.defineProperty(host, "connected", { value: true });
    host.settings.taskChat = true;
    return host;
  });
  const panel = new Panel(new Map(devices.map((host) => [host.id, host])), new Store(state));
  const { manager } = panel.projects;
  const task = { name: "Study", model: "gpt-6.2-sol", hostId: "alpha" };
  const lead = manager.createTask(task);
  const project = manager.promoteTask(lead.id, "Notes");
  const tools = manager.toolsFor(lead)!.tools;
  const list = tools.find((t) => t.name === "list_devices")!;
  const start = tools.find((t) => t.name === "start_task")!;
  assert.match(await list.handler({}), /beta/);
  devices[1].libraryId = crypto.randomUUID();
  assert.match(await list.handler({}), /beta/);
  const request = { type: "create_task", ...task, hostId: "beta", projectId: project.id };
  assert.equal(
    panel.libraries.route(request, () => {}),
    undefined,
  );
  const worker = manager.createTask(request);
  assert.equal(worker.hostId, "beta");
  assert.equal(worker.projectLink?.projectId, project.id);
  await start.handler({ name: "Worker", prompt: "Study", host_id: "beta" });
});

void test("interrupted project deletion preserves its lead and other projects across restart", (t) => {
  const { db, state } = database(t);
  const hosts = new Map(
    ["alpha", "beta"].map((id) => [id, new RemoteHost(id, id, undefined, () => {})]),
  );
  const store = new Store(state);
  for (const id of hosts.keys()) {
    const w = new Workspace(id, id, "repo", id, "/repo", hosts);
    w.projectLink = { role: "lead", projectId: id };
    store.save(w);
  }
  const worker = new Workspace("worker", "Worker", "repo", "beta", "/repo", hosts);
  worker.projectLink = { role: "worker", projectId: "alpha" };
  store.save(worker);
  const open = () => new Panel(hosts, new Store(state));
  const panel = open();
  db.exec(
    "CREATE TRIGGER fail_delete BEFORE DELETE ON projects_data WHEN OLD.project='alpha' BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  assert.throws(() => panel.projects.manager.delete("alpha"), /Failed to persist project data/);
  const restored = open();
  assert.equal(restored.resource("worker", false)?.projectId, "alpha");
  assert.equal(restored.projects.manager.get("alpha")?.leadWorkspaceId, "alpha");
  assert.equal(restored.projects.manager.get("beta")?.leadWorkspaceId, "beta");
  db.exec("DROP TRIGGER fail_delete");
  restored.projects.manager.delete("alpha");
  const after = open();
  assert.deepEqual(
    after.projects.manager.list().map((p) => p.id),
    ["beta"],
  );
  assert.equal(after.resource("worker", false)!.projectId, undefined);
});

void test("interrupted creation cannot resurrect a partial lead as a legacy project", (t) => {
  const { db, state } = database(t);
  const host = new RemoteHost("alpha", "alpha", undefined, () => {});
  Object.defineProperty(host, "connected", { value: true });
  const hosts = new Map([["alpha", host]]);
  const open = () => new Panel(hosts, new Store(state));
  const panel = open();
  db.exec(`CREATE TRIGGER fail_create BEFORE INSERT ON projects_data WHEN NEW.kind='project' BEGIN SELECT RAISE(ABORT,'fixture'); END;
    CREATE TRIGGER fail_cleanup BEFORE DELETE ON history BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  assert.throws(() => panel.projects.manager.create("A", "/a", undefined, "alpha"), /fixture/);
  db.exec("DROP TRIGGER fail_create; DROP TRIGGER fail_cleanup");
  assert.equal(open().projects.manager.list().length, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM history").get()!.n, 0);
  const project = open().projects.manager.create("A", "/a", undefined, "alpha");
  assert.equal(open().projects.manager.get(project.id)?.leadWorkspaceId, project.leadWorkspaceId);
});

void test("interrupted issue move never duplicates an issue across modules", (t) => {
  const { db, state } = database(t);
  const data = new ProjectData({ state });
  const p = data.create("A", "/a");
  data.save(p);
  const issues = data.issues(p.id);
  const board = new IssueBoard(issues, () => []);
  for (const module of ["a", "b"]) board.writeGroup({ module, title: module });
  board.write([{ id: "q", module: "a", text: "question" }]);
  db.exec(
    `CREATE TRIGGER fail_move BEFORE INSERT ON projects_data WHEN NEW.kind='issues' AND NEW.name='a' AND json_array_length(CAST(NEW.data AS TEXT),'$.issues')=0 BEGIN SELECT RAISE(ABORT,'fixture'); END`,
  );
  assert.throws(() => board.write([{ id: "q", module: "b" }]), /Failed to persist/);
  let commits = 0;
  const restored = new ProjectData({
    state,
    checkCapacity: () => {
      commits++;
    },
  }).issues(p.id);
  assert.deepEqual(
    restored.get("a")?.issues.map((i) => i.id),
    ["q"],
  );
  assert.deepEqual(restored.get("b")?.issues, []);
  db.exec("DROP TRIGGER fail_move");
  new IssueBoard(restored, () => []).write([{ id: "q", module: "b" }]);
  assert.equal(commits, 1);
  assert.deepEqual(restored.get("a")?.issues, []);
  assert.deepEqual(
    restored.get("b")?.issues.map((i) => i.id),
    ["q"],
  );
});

void test("an existing history-only center upgrades once without adopting unrelated workspaces", (t) => {
  const { db, state } = database(t);
  const hosts = new Map(
    ["alpha", "beta"].map((id) => [id, new RemoteHost(id, id, undefined, () => {})]),
  );
  const old = new Store(state);
  const loose = new Workspace("plain", "Plain", "repo", "alpha", "/repo", hosts);
  old.save(loose);
  for (const host of hosts.keys()) {
    const lead = new Workspace(host, host + " · lead", "repo", host, "/repo", hosts);
    lead.projectLink = { projectId: "old-" + host, role: "lead" };
    old.save(lead);
  }
  const snapshot = () => db.prepare("SELECT * FROM history ORDER BY workspace,position,part").all();
  const before = snapshot();
  assert.equal(
    db.prepare("SELECT name FROM sqlite_master WHERE name='projects_data'").get(),
    undefined,
  );
  for (let i = 0; i < 2; i++) {
    const panel = new Panel(hosts, new Store(state));
    assert.equal(panel.projects.manager.list().length, 2);
    for (const host of hosts.keys())
      assert.deepEqual(panel.projects.get("old-" + host), { root: "/repo", hostId: host });
    assert.equal(panel.resource("plain", false)?.projectId, undefined);
    assert.deepEqual(snapshot(), before);
  }
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM projects_data WHERE kind='project'").get()!.n,
    2,
  );
  const p = new ProjectData({ state });
  const alpha = p.get("old-alpha")!;
  assert.throws(() => p.restore([alpha, alpha]), /Multiple lead/);
  assert.throws(() => p.restore([{ ...alpha, hostId: "beta" }]), /does not match/);
  assert.throws(() => p.restore([{ ...alpha, leadWorkspaceId: "beta" }]), /does not match/);
  assert.throws(() => p.restore([alpha]), /missing its lead/);
});

void test("project records stay bounded, roll back in full and delete only their owner's rows", async (t) => {
  const { db, state } = database(t);
  let checks = 0;
  const store = {
    state,
    checkCapacity: () => {
      checks++;
    },
  };
  const data = new ProjectData(store);
  const p = data.create("First", "/repo"),
    q = data.create("Second", "/repo");
  data.save({ ...p, hostId: "alpha", leadWorkspaceId: "first" });
  data.save({ ...q, hostId: "beta", leadWorkspaceId: "second" });
  const large = "界".repeat(730000);
  const base = {
    id: "core",
    title: "Before",
    issues: [],
    groups: [],
    objectives: [],
    updatedAt: 1,
  };
  const issues = data.issues(p.id);
  issues.writeAll([base, { ...base, id: "other" }]);
  issues.reserve(["01-01#42"]);
  const previous = checks;
  db.exec(
    "CREATE TRIGGER fail_part BEFORE INSERT ON projects_data WHEN NEW.kind='issues' AND NEW.name='other' AND NEW.part=1 BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  assert.throws(
    () =>
      issues.writeAll([
        { ...base, title: "After" },
        { ...base, id: "other", notes: large },
      ]),
    /Failed to persist/,
  );
  assert.equal(checks, previous);
  assert.equal(issues.get("core")?.title, "Before");
  assert.equal(issues.get("other")?.notes, undefined);
  db.exec("DROP TRIGGER fail_part");
  issues.write({ ...base, id: "other", notes: large });
  assert.equal(checks, previous + 1);
  const max = db.prepare("SELECT MAX(length(data)) AS bytes FROM projects_data").get()!;
  assert.ok(Number(max.bytes) <= 512 * 1024);
  const note = data.notes(p.id, true);
  await note.handler({ file: "sub/test.md", content: "界".repeat(400000) });
  await note.handler({ file: "sub/test.md", content: "" });
  await data.notes(q.id, true).handler({ file: "sub/test.md", content: "kept" });
  const restored = new ProjectData(store);
  assert.ok(restored.issues(p.id).get("other")?.notes === large);
  assert.equal(restored.issues(p.id).allocate([], new Date("2026-01-01T12:00:00Z")), "01-01#43");
  assert.equal(restored.notesSize(p.id).bytes, 0);
  assert.equal(await restored.notes(p.id, false).handler({ file: "sub/test.md" }), "");
  assert.equal(
    db
      .prepare("SELECT count(*) AS n FROM projects_data WHERE project=? AND kind='notes'")
      .get(p.id)!.n,
    1,
  );
  restored.remove(p.id);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM projects_data WHERE project=?").get(p.id)!.n,
    0,
  );
  const reopened = new ProjectData(store);
  assert.equal(reopened.get(p.id), undefined);
  assert.equal(await reopened.notes(q.id, false).handler({ file: "sub/test.md" }), "kept");
});

for (const change of ["project", "worker", "agent", "device"]) {
  void test("discards a pending folder grant after a change of " + change, async (t) => {
    const { state } = database(t);
    const device = () => {
      const host = new RemoteHost("desktop", "Desktop", undefined, () => {});
      Object.defineProperty(host, "connected", { value: true });
      host.settings.taskChat = true;
      return host;
    };
    const host = device();
    const hosts = new Map([[host.id, host]]);
    t.mock.method(host, "request", () => Promise.resolve({ cwd: "/books" }));
    const { projects } = new Panel(hosts, new Store(state));
    const { manager } = projects;
    const create = { name: "Study", model: "claude-opus-5-5", hostId: host.id };
    const task = manager.createTask(create);
    const project = change === "worker" ? manager.promoteTask(task.id, "Study") : undefined;
    const action = project
      ? { type: "bind_project_folder", projectId: project.id, path: "/books" }
      : { type: "promote_task", workspaceId: task.id, name: "Study", path: "/books" };
    const pending = projects.handle(action, () => true);
    if (change === "project") manager.promoteTask(task.id, "Another group");
    if (change === "agent") task.addAgent("Other", create.model, "", "", {});
    if (change === "device") hosts.set(host.id, device());
    if (project) manager.createTask({ ...create, projectId: project.id });
    await assert.rejects(Promise.resolve(pending), /changed|disconnected/i);
    assert.equal(task.task, true);
    assert.equal(task.cwd, "");
    assert.equal(
      manager.list().some((p) => p.root === "/books"),
      false,
    );
    const restored = new Panel(hosts, new Store(state));
    assert.equal(
      restored.projects.manager.list().some((p) => p.root === "/books"),
      false,
    );
  });
}

void test("binds a folder to a task project and supports folder on promote_task atomically across restart", async (t) => {
  const { state } = database(t);
  const host = new RemoteHost("desktop", "Desktop", undefined, () => {});
  Object.defineProperty(host, "connected", { value: true });
  host.settings.taskChat = true;
  const resolveCalls: unknown[] = [];
  t.mock.method(host, "request", (method: string, data: unknown) => {
    assert.equal(method, "resolve");
    resolveCalls.push(data);
    const { cwd } = data as { cwd: string };
    return Promise.resolve({ cwd, root: cwd });
  });
  const hosts = new Map([[host.id, host]]);
  const panel = new Panel(hosts, new Store(state));
  const { manager } = panel.projects;

  const lead = manager.createTask({
    name: "Chord",
    model: "claude-opus-5-5",
    hostId: "desktop",
  });
  const promoted = manager.promoteTask(lead.id, "chord");
  assert.equal(promoted.taskProject, true);
  const writeObjective = manager
    .toolsFor(lead)!
    .tools.find((tool) => tool.name === "write_objective")!;
  await writeObjective.handler({ id: "core/init", title: "Init", goal: "Keep board" });

  await panel.projects.handle(
    { type: "bind_project_folder", projectId: promoted.id, path: "/projects/chord" },
    () => true,
  );
  assert.deepEqual(resolveCalls, [{ cwd: "/projects/chord", createIfMissing: true }]);
  assert.equal(manager.get(promoted.id)?.taskProject, undefined);
  assert.equal(manager.get(promoted.id)?.root, "/projects/chord");
  assert.equal(lead.task, undefined);
  assert.equal(lead.cwd, "/projects/chord");

  // Direct promote_task with path in one step
  const direct = manager.createTask({
    name: "Direct",
    model: "claude-opus-5-5",
    hostId: "desktop",
  });
  await panel.projects.handle(
    { type: "promote_task", workspaceId: direct.id, name: "direct", path: "/projects/direct" },
    () => true,
  );
  assert.equal(resolveCalls.length, 2);
  assert.equal(direct.task, undefined);
  assert.equal(direct.cwd, "/projects/direct");

  // Reopen Durable Object state: ProjectData.restore must validate project.root === lead.cwd
  const reopened = new Panel(hosts, new Store(state));
  assert.deepEqual(reopened.projects.get(promoted.id), {
    root: "/projects/chord",
    hostId: "desktop",
  });
  const objectives = reopened.projects.manager
    .list()
    .find((p) => p.id === promoted.id)!
    .objectives.map((o) => ("id" in o ? o.id : ""));
  assert.deepEqual(objectives, ["core/init"]);
  assert.equal(reopened.resource(direct.id, false)?.cwd, "/projects/direct");
});

void test("keeps task workers on another device when binding, then routes saved project folders by device", async (t) => {
  const { state } = database(t);
  const hosts = new Map(
    ["desktop", "phone"].map((id) => {
      const host = new RemoteHost(id, id, undefined, () => {});
      Object.defineProperty(host, "connected", { value: true });
      host.settings.taskChat = true;
      t.mock.method(host, "request", (method: string, data: { cwd: string }) => {
        if (method === "trees") return Promise.resolve([]);
        assert.equal(method, "resolve");
        return Promise.resolve({ cwd: data.cwd, root: data.cwd });
      });
      return [id, host] as const;
    }),
  );
  const panel = new Panel(hosts, new Store(state));
  const { manager } = panel.projects;
  const model = "claude-opus-5-5";
  const lead = manager.createTask({ name: "Lead", model, hostId: "desktop" });
  const project = manager.promoteTask(lead.id, "Devices");
  const worker = manager.createTask(
    { name: "Research", model, hostId: "phone", projectId: project.id },
    true,
  );
  const archived = manager.createTask({
    name: "Notes",
    model,
    hostId: "phone",
    projectId: project.id,
  });
  await panel.projects.handle({ type: "archive_workspace", workspaceId: archived.id }, () => true);
  const session = worker.resolveAgent()!.session;
  const primary = { projectId: project.id, path: "/src", hostId: "desktop" };
  const second = { ...primary, hostId: "phone" };
  await panel.projects.handle({ ...primary, type: "bind_project_folder" }, () => true);
  assert.equal(lead.cwd, "/src");
  assert.equal(worker.resolveAgent()!.session, session);
  assert.equal(worker.task, true);
  assert.equal(worker.cwd, "");
  assert.equal(worker.projectLink?.projectId, project.id);
  assert.equal(archived.projectLink?.projectId, project.id);
  const status = await manager
    .toolsFor(lead)!
    .tools.find((tool) => tool.name === "project_status")!
    .handler({});
  assert.ok(status.includes(worker.id));
  assert.ok(!status.includes(archived.id));
  const tools = manager.toolsFor(worker)!.tools.map((tool) => tool.name);
  assert.ok(tools.includes("finish_task"));
  assert.ok(
    !tools.includes("set_working_dir") &&
      !tools.includes("send_file") &&
      !tools.includes("search_history"),
  );
  await panel.projects.handle({ ...second, type: "add_project_folder" }, () => true);
  assert.equal(manager.ensureFor("/src", undefined, "phone", "/src").id, project.id);
  await assert.rejects(
    manager.editFolder(project.id, "phone", "/src", true, () => true),
    /already belongs/,
  );
  await assert.rejects(
    manager.editFolder(project.id, "desktop", "/src", false, () => true),
    /Unknown additional/,
  );
  const restored = new Panel(hosts, new Store(state));
  assert.deepEqual(restored.projects.manager.get(project.id)?.folders, [
    { hostId: "phone", path: "/src" },
  ]);
  assert.equal(restored.resource(worker.id, false)?.projectId, project.id);
  assert.equal(restored.resource(archived.id, false)?.projectId, project.id);
  await restored.projects.handle({ ...second, type: "remove_project_folder" }, () => true);
  assert.equal(restored.projects.manager.get(project.id)?.folders, undefined);
  assert.equal(restored.resource(worker.id, false)?.projectId, project.id);
});

void test("create_workspace with explicit projectId attaches to that project even for a non-git subfolder or other device", async (t) => {
  const { state } = database(t);
  const desktop = new RemoteHost("desktop", "Desktop", undefined, () => {});
  const phone = new RemoteHost("phone", "Phone", undefined, () => {});
  Object.defineProperty(desktop, "connected", { value: true });
  Object.defineProperty(phone, "connected", { value: true });
  for (const host of [desktop, phone]) {
    t.mock.method(host, "request", (method: string, data: unknown) => {
      assert.equal(method, "resolve");
      const { cwd } = data as { cwd: string };
      // Non-git folder: root equals the exact subfolder, different from project.root!
      return Promise.resolve({ cwd, root: cwd });
    });
  }
  const hosts = new Map([
    [desktop.id, desktop],
    [phone.id, phone],
  ]);
  const panel = new Panel(hosts, new Store(state));
  const { manager } = panel.projects;

  await panel.projects.handle(
    { type: "create_project", name: "Study", path: "/study", hostId: "desktop" },
    () => true,
  );
  assert.equal(manager.list().length, 1);
  const project = manager.list()[0];

  // Adding a workspace in a non-git subfolder with projectId must NOT create a second project
  await panel.projects.handle(
    {
      type: "create_workspace",
      name: "Chapter 1",
      path: "/study/ch1",
      hostId: "desktop",
      projectId: project.id,
    },
    () => true,
  );
  // Adding a workspace on another device with projectId must ALSO stay inside the same project
  await panel.projects.handle(
    {
      type: "create_workspace",
      name: "Phone Notes",
      path: "/storage/notes",
      hostId: "phone",
      projectId: project.id,
    },
    () => true,
  );
  assert.equal(manager.list().length, 1);
  const members = [...panel.projects.manager.list()];
  assert.equal(members.length, 1);
  const created = panel.projects.get(project.id);
  assert.deepEqual(created, { root: "/study", hostId: "desktop" });
});
