import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi, onTestFinished } from "vitest";
import { openSource } from "../../scripts/device-runtime";
import { RemoteHost } from "../core/remote";
import { Libraries } from "../core/libraries";
import { diskCache } from "../local/cache";
import { FakeHost, type FakeSession } from "./fakes";

const create = {
  type: "create_task",
  hostId: "desktop",
  model: "claude-opus-5-5",
  name: "Quick chat",
};

it("recovers an interrupted promotion in the portable library", async () => {
  const base = mkdtempSync(join(tmpdir(), "yoke-pending-"));
  writeFileSync(join(base, "config.toml"), "");
  class Tasks extends FakeHost {
    sessions = new Map<string, FakeSession>();
    override getInfo() {
      return { ...super.getInfo(), taskChat: true };
    }
    override createSession(agentId: string, config: Parameters<FakeHost["createSession"]>[1]) {
      const s = super.createSession(agentId, config) as FakeSession;
      this.sessions.set(agentId, s);
      return s;
    }
    override restoreSession(agentId: string, state: Parameters<FakeHost["restoreSession"]>[1]) {
      const s = super.restoreSession(agentId, state) as FakeSession;
      this.sessions.set(agentId, s);
      return s;
    }
    override destroySession(agentId: string) {
      super.destroySession(agentId);
      this.sessions.delete(agentId);
    }
  }
  const device = new Tasks();
  let source = openSource(base, () => {}, device);
  try {
    await source.request({ body: { ...create, hostId: "local" } });
    const workspaceId = source.snapshot().workspaces[0].id;
    source.close();
    const dir = join(base, ".yoke", "projects", "proj-interrupted");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "project.json"),
      JSON.stringify({
        id: "proj-interrupted",
        hostId: "local",
        name: "Interrupted",
        root: "",
        leadWorkspaceId: workspaceId,
        taskProject: true,
        createdAt: 1,
      }),
    );
    source = openSource(base, () => {}, device);
    expect(source.snapshot().projects).toEqual([]);
    await source.request({ body: { type: "promote_task", workspaceId, name: "Interrupted" } });
    expect(source.snapshot().projects.map((p) => p.id)).toEqual(["proj-interrupted"]);
  } finally {
    source.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["claude-opus-5-5", "gpt-6.2-sol"])(
  "keeps the original %s task on its device through two independent centers and revokes old worker tools",
  async (model) => {
    const base = mkdtempSync(join(tmpdir(), "yoke-task-"));
    writeFileSync(join(base, "config.toml"), "");
    class Tasks extends FakeHost {
      override getInfo() {
        return { ...super.getInfo(), taskChat: true };
      }
    }
    const device = new Tasks();
    let source = openSource(base, () => {}, device);
    const identity = source.id;
    const centers: Libraries[] = [];
    onTestFinished(() => {
      source.close();
      for (const c of centers) c.close();
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    });
    function connect(key: string) {
      const path = join(base, key);
      mkdirSync(path);
      const library = new Libraries(
        diskCache(path),
        () => {},
        () => false,
        () => ({}),
      );
      centers.push(library);
      const host = new RemoteHost("desktop", "Desktop", undefined, () => {});
      library.attach(host);
      host.libraryId = source.id;
      vi.spyOn(host, "connected", "get").mockReturnValue(true);
      vi.spyOn(host, "request").mockImplementation((_, params) => source.request(params));
      const sync = () =>
        host.onLibrary!({
          id: source.id,
          frame: { type: "library_snapshot", ...source.snapshot() },
        });
      sync();
      return async (body: Record<string, unknown>) => {
        const result = library.route(body, () => {});
        expect(result).toBeDefined();
        await result;
        sync();
      };
    }
    const a = connect("a");
    await a({ ...create, model, effort: "high" });
    const old = source.snapshot().workspaces[0];
    expect(old.agents[0].model).toBe(model);
    expect(device.lastSession?.getState().config).toMatchObject({
      task: true,
      backend: model === "gpt-6.2-sol" ? "codex" : "claude",
      effort: "high",
    });
    expect(old.task).toBe(true);
    expect(old.projectLink).toBeUndefined();
    source.close();
    source = openSource(base, () => {}, device);
    expect(source.id).toBe(identity);
    expect(source.snapshot().projects).toEqual([]);
    const b = connect("b");
    await b({ type: "promote_task", workspaceId: old.id, name: "Study" });
    const project = source.snapshot().projects[0];
    expect(project).toMatchObject({ taskProject: true, leadWorkspaceId: old.id });
    expect(source.snapshot().workspaces[0].agents[0].id).toBe(old.agents[0].id);
    expect(source.snapshot().workspaces[0].agents[0].model).toBe(model);
    const start = device.lastSession!.panelTools!.tools.find((t) => t.name === "start_task")!;
    await expect(
      start.handler({ host_id: "other-device", name: "Remote", prompt: "On the target only" }),
    ).rejects.toThrow();
    expect(source.snapshot().workspaces.map((w) => w.id)).toEqual([old.id]);
    await b({ ...create, model, name: "Collaborator", projectId: project.id });
    const worker = source.snapshot().workspaces.find((w) => w.id !== old.id)!;
    const peer = device.lastSession!;
    expect(peer.panelTools?.workerReporting).toBe(false);
    expect(peer.panelTools?.tools.some((t) => t.name === "read_session")).toBe(false);
    const report = { type: "set_reporting", workspaceId: worker.id, reports: true };
    await b({ ...report });
    const oldReport = peer.panelTools!.tools.find((t) => t.name === "report_progress")!;
    await b({ ...report, reports: false });
    await b({ ...report });
    await expect(oldReport.handler({ message: "late" })).rejects.toThrow(/permissions/i);
    expect(source.snapshot().workspaces).toHaveLength(2);
  },
);

it("rejects creation on older hosts without changing the library", async () => {
  const base = mkdtempSync(join(tmpdir(), "yoke-old-"));
  writeFileSync(join(base, "config.toml"), "");
  const source = openSource(base, () => {}, new FakeHost());
  try {
    await expect(source.request({ body: { ...create, hostId: "local" } })).rejects.toThrow(
      /unavailable/,
    );
    expect(source.snapshot().workspaces).toHaveLength(0);
  } finally {
    source.close();
    rmSync(base, { force: true, recursive: true, maxRetries: 4 });
  }
});

it("binds a folder to an existing task project and supports folder on upgrade in the portable library", async () => {
  const base = mkdtempSync(join(tmpdir(), "yoke-bind-"));
  const chordDir = join(base, "chord-repo");
  const directDir = join(base, "direct-repo");
  writeFileSync(join(base, "config.toml"), "");
  class Tasks extends FakeHost {
    sessions = new Map<string, FakeSession>();
    override getInfo() {
      return { ...super.getInfo(), taskChat: true };
    }
    override createSession(agentId: string, config: Parameters<FakeHost["createSession"]>[1]) {
      const s = super.createSession(agentId, config) as FakeSession;
      this.sessions.set(agentId, s);
      return s;
    }
    override restoreSession(agentId: string, state: Parameters<FakeHost["restoreSession"]>[1]) {
      const s = super.restoreSession(agentId, state) as FakeSession;
      this.sessions.set(agentId, s);
      return s;
    }
    override destroySession(agentId: string) {
      super.destroySession(agentId);
      this.sessions.delete(agentId);
    }
  }
  const device = new Tasks();
  let source = openSource(base, () => {}, device);
  const cacheDir = join(base, "cache");
  mkdirSync(cacheDir);
  const library = new Libraries(
    diskCache(cacheDir),
    () => {},
    () => false,
    () => ({}),
  );
  onTestFinished(() => {
    source.close();
    library.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const host = new RemoteHost("desktop", "Desktop", undefined, () => {});
  library.attach(host);
  host.libraryId = source.id;
  vi.spyOn(host, "connected", "get").mockReturnValue(true);
  vi.spyOn(host, "request").mockImplementation((_, params) => source.request(params));
  const sync = () =>
    host.onLibrary!({
      id: source.id,
      frame: { type: "library_snapshot", ...source.snapshot() },
    });
  const route = async (body: Record<string, unknown>) => {
    const result = library.route(body, () => {});
    expect(result).toBeDefined();
    await result;
    sync();
  };
  sync();

  // 1. Create temporary task, record chat history, promote without folder, add board objective & worker
  await route({ ...create, name: "Chord chat", effort: "high" });
  const lead = source.snapshot().workspaces[0];
  await route({ type: "send_message", workspaceId: lead.id, content: "keep this history" });
  const leadSession = device.sessions.get(lead.agents[0].id)!;
  leadSession.isRunning = false;
  leadSession.emit("event", { kind: "text", content: "reply saved" });
  leadSession.emit("event", { kind: "result", content: "" });
  await route({ type: "promote_task", workspaceId: lead.id, name: "chord" });
  const promoted = source.snapshot().projects[0];
  expect(promoted).toMatchObject({ name: "chord", taskProject: true, root: "" });
  const writeObj = device.sessions
    .get(lead.agents[0].id)!
    .panelTools!.tools.find((t) => t.name === "write_objective")!;
  await writeObj.handler({ id: "core/plan", title: "Plan", goal: "Ship chord" });
  await route({ ...create, name: "Helper", projectId: promoted.id });
  const worker = source.snapshot().workspaces.find((w) => w.id !== lead.id)!;

  // 2. Bind missing folder chordDir (created automatically) via Libraries.route
  await route({ type: "bind_project_folder", projectId: promoted.id, path: chordDir });
  const boundProject = source.snapshot().projects.find((p) => p.id === promoted.id)!;
  expect(boundProject.taskProject).toBeUndefined();
  expect(boundProject.root).toBe(chordDir);
  expect(boundProject.objectives.map((o) => ("id" in o ? o.id : ""))).toContain("core/plan");

  const second = join(base, "second");
  mkdirSync(second);
  const folder = { projectId: promoted.id, hostId: host.id, path: second };
  await route({ ...folder, type: "add_project_folder" });
  expect(source.snapshot().projects[0].folders).toEqual([{ hostId: "local", path: second }]);
  expect(library.view().projects[0].folders).toEqual([{ hostId: host.id, path: second }]);
  await expect(route({ ...folder, hostId: "another", type: "add_project_folder" })).rejects.toThrow(
    /does not support remote execution/,
  );
  await route({ ...folder, type: "remove_project_folder" });
  expect(source.snapshot().projects[0].folders).toBeUndefined();

  const boundLead = source.snapshot().workspaces.find((w) => w.id === lead.id)!;
  const boundWorker = source.snapshot().workspaces.find((w) => w.id === worker.id)!;
  expect(boundLead.task).toBeUndefined();
  expect(boundLead.cwd).toBe(chordDir);
  expect(boundLead.agents[0].id).toBe(lead.agents[0].id);
  expect(boundWorker.task).toBeUndefined();
  expect(boundWorker.cwd).toBe(chordDir);
  expect(device.sessions.get(lead.agents[0].id)!.getState().config).toMatchObject({
    cwd: chordDir,
    effort: "high",
  });
  expect(device.sessions.get(lead.agents[0].id)!.getState().config.task).toBeUndefined();
  expect(
    device.sessions
      .get(lead.agents[0].id)!
      .panelTools!.tools.some((t) => t.name === "start_session"),
  ).toBe(true);
  expect(
    device.sessions.get(lead.agents[0].id)!.panelTools!.tools.some((t) => t.name === "start_task"),
  ).toBe(false);

  // Binding again must be rejected cleanly
  await expect(
    route({ type: "bind_project_folder", projectId: promoted.id, path: directDir }),
  ).rejects.toThrow(/already has a directory/i);

  // 3. Upgrade a fresh temporary chat directly with a folder path in one step
  await route({ ...create, name: "Direct chat" });
  const directWs = source
    .snapshot()
    .workspaces.find((w) => w.id !== lead.id && w.id !== worker.id)!;
  await route({
    type: "promote_task",
    workspaceId: directWs.id,
    name: "direct",
    path: directDir,
  });
  const directProj = source.snapshot().projects.find((p) => p.name === "direct")!;
  expect(directProj.taskProject).toBeUndefined();
  expect(directProj.root).toBe(directDir);
  expect(source.snapshot().workspaces.find((w) => w.id === directWs.id)).toMatchObject({
    cwd: directDir,
  });

  // 4. Restart portable library and verify messages, objectives & non-task directory projects survive
  source.close();
  source = openSource(base, () => {}, device);
  expect(source.snapshot().projects.find((p) => p.id === promoted.id)).toMatchObject({
    root: chordDir,
  });
  expect(
    source
      .snapshot()
      .projects.find((p) => p.id === promoted.id)!
      .objectives.map((o) => ("id" in o ? o.id : "")),
  ).toContain("core/plan");
  const page = JSON.parse(
    (
      await source.request({
        body: { type: "load_messages", workspaceId: lead.id, limit: 20 },
      })
    ).data!,
  ) as { messages: Array<{ content: string }> };
  expect(page.messages.some((m) => m.content === "keep this history")).toBe(true);
  expect(page.messages.some((m) => m.content.includes("Bound workspace folder"))).toBe(true);

  // 5. Worktree listing, manual cwd switching, and git refresh work on portable libraries
  const worktreesReply = JSON.parse(
    (
      await source.request({
        body: { type: "list_worktrees", workspaceId: worker.id },
      })
    ).data!,
  ) as { type: string; workspaceId: string; cwd: string; worktrees: Array<{ path: string }> };
  expect(worktreesReply.type).toBe("workspace_worktrees");
  expect(worktreesReply.workspaceId).toBe(worker.id);
  expect(worktreesReply.cwd).toBe(chordDir);
  expect(worktreesReply.worktrees.some((wt) => wt.path === chordDir)).toBe(true);

  await source.request({
    body: { type: "set_workspace_cwd", workspaceId: worker.id, path: directDir },
  });
  expect(source.snapshot().workspaces.find((w) => w.id === worker.id)?.cwd).toBe(directDir);

  await source.request({
    body: { type: "refresh_workspace_git", workspaceId: worker.id },
  });
});
