import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi, onTestFinished } from "vitest";
import { Source } from "../../src/node/library/source";
import { RemoteHost } from "../../src/server/core/remote";
import { Libraries } from "../../src/server/core/libraries";
import { diskCache } from "../../src/server/local/cache";
import { FakeHost } from "./fakes";

const create = {
  type: "create_task",
  hostId: "desktop",
  model: "claude-opus-5-5",
  name: "Quick chat",
};

it("recovers an interrupted promotion in the portable library", async () => {
  const base = mkdtempSync(join(tmpdir(), "arteam-pending-"));
  writeFileSync(join(base, "config.toml"), "");
  class Tasks extends FakeHost {
    override getInfo() {
      return { ...super.getInfo(), taskChat: true };
    }
  }
  const device = new Tasks();
  let source = new Source(base, () => {}, device);
  try {
    await source.request({ body: { ...create, hostId: "local" } });
    const workspaceId = source.snapshot().workspaces[0].id;
    source.close();
    const dir = join(base, ".agent-team", "projects", "proj-interrupted");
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
    source = new Source(base, () => {}, device);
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
    const base = mkdtempSync(join(tmpdir(), "arteam-task-"));
    writeFileSync(join(base, "config.toml"), "");
    class Tasks extends FakeHost {
      override getInfo() {
        return { ...super.getInfo(), taskChat: true };
      }
    }
    const device = new Tasks();
    let source = new Source(base, () => {}, device);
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
    source = new Source(base, () => {}, device);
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
  const base = mkdtempSync(join(tmpdir(), "arteam-old-"));
  writeFileSync(join(base, "config.toml"), "");
  const source = new Source(base, () => {}, new FakeHost());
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
