import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { RemoteHost } from "../core/remote";
import { TaskSearches } from "../core/search/tasks";
import { Workspace } from "../core/workspace/workspace";
import { setupProjects } from "./projectHarness";

const book = {
  partial: false,
  files: [{ path: "guide.pdf", size: 4, modified: 1, revision: "a".repeat(64) }],
};

function device(id: string) {
  const host = new RemoteHost(id, id, undefined, () => {});
  vi.spyOn(host, "connected", "get").mockReturnValue(true);
  const folder = { id: "books", label: "Books", version: randomUUID() };
  host.settings.shares = [folder];
  host.settings.peerPool = 1;
  host.settings.pdfImages = true;
  const request = vi.spyOn(host, "request").mockRejectedValue(Error("Unexpected request"));
  const notify = vi.spyOn(host.channel, "notify").mockImplementation(() => {});
  return {
    host,
    request,
    notify,
    selection: { device: id, share: folder.id, version: folder.version },
  };
}

function setup() {
  const { manager, registry, workspaces, host, call, session } = setupProjects();
  const local = registry.get("local")!;
  vi.spyOn(local, "getInfo").mockReturnValue({ ...local.getInfo(), taskChat: true });
  host.devices = () => [local.getInfo()];
  const task = new Workspace("task", "Read", "", local.id, "", registry);
  task.task = true;
  workspaces.set(task.id, task);
  const agent = task.addAgent("Reader", "claude-opus-5-5", "", "", {});
  const source = device("source"),
    target = device("target");
  const devices = new Map([source, target].map((d) => [d.host.id, d.host]));
  const searches = new TaskSearches({
    projects: manager,
    tasks: workspaces,
    library: () => undefined,
    remote: (id) => devices.get(id),
  });
  const socket = {};
  onTestFinished(() => {
    searches.close();
    task.dispose();
  });
  const id = { requestId: 7, workspaceId: task.id, agentId: agent.id };
  const states: string[] = [];
  const send = (event: { state: string }) => states.push(event.state);
  const search = async (both = false) => {
    const targets = both ? [source.selection, target.selection] : [source.selection];
    searches.route(socket, { type: "grant_task_search", ...id, targets }, send);
    expect(states).toEqual(["ready"]);
    const cli = session(task);
    cli.isRunning = true;
    try {
      return await call(task, "find_files", { name: "guide" });
    } finally {
      cli.isRunning = false;
      cli.emit("runState", "idle");
    }
  };
  const extract = () =>
    searches.route(
      socket,
      {
        type: "extract_images",
        ...id,
        device: source.host.id,
        destination: target.host.id,
        revision: book.files[0].revision,
        allowRead: true,
        allowExtract: true,
      },
      send,
    );
  return { search, extract, searches, states, manager, task, source, target, devices };
}

it("revokes a completed conversation search when it becomes a project", async () => {
  const { source, target, search, manager, task, extract, states } = setup();
  source.request.mockResolvedValueOnce(book);
  await search();
  expect(states).toContain("done");
  manager.promoteTask(task.id, "Reading group");
  extract();
  expect(states.at(-1)).toBe("failed");
  expect(target.request).not.toHaveBeenCalled();
  expect(source.request).toHaveBeenCalledTimes(1);
});

it("cancels a revoked share immediately while the other device completes its search", async () => {
  const { source, target, search, searches } = setup();
  source.request.mockResolvedValueOnce(book);
  target.request.mockResolvedValueOnce(book);
  const result = search(true);
  expect(source.request).toHaveBeenCalledOnce();
  source.host.settings.shares = [];
  searches.changed(source.host);
  const runs = JSON.parse(await result) as unknown[];
  expect(runs).toEqual([
    expect.objectContaining({ device: "source", status: "offline" }),
    expect.objectContaining({ device: "target", status: "done" }),
  ]);
  expect(source.notify).toHaveBeenCalledWith("stop_metadata", expect.anything(), { replay: false });
  expect(target.notify).not.toHaveBeenCalled();
});

it.each(["version", "extractor", "replacement"])(
  "closes both ends of a pending PDF job on %s change",
  async (change) => {
    const { source, target, devices, search, extract, searches, states } = setup();
    source.request.mockResolvedValueOnce(book);
    await search();
    states.length = 0;
    source.request.mockResolvedValueOnce(undefined);
    target.request.mockResolvedValueOnce(undefined);
    extract();
    expect(states).toEqual(["sending"]);
    searches.changed(target.host);
    expect(states).toEqual(["sending"]);
    if (change === "version") source.host.settings.shares![0].version = randomUUID();
    if (change === "extractor") delete target.host.settings.pdfImages;
    if (change === "replacement") devices.set("source", device("source").host);
    searches.changed(change === "extractor" ? target.host : source.host);
    expect(states).toEqual(["sending", "failed"]);
    for (const d of [source, target]) {
      expect(d.notify).toHaveBeenCalledWith("pdf_job", expect.objectContaining({ op: "close" }), {
        replay: false,
      });
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(states).toEqual(["sending", "failed"]);
    expect(source.request).toHaveBeenCalledTimes(2);
    expect(target.request).toHaveBeenCalledTimes(1);
  },
);
