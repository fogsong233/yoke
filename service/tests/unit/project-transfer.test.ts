import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { setupProjects } from "./projectHarness";

function setup() {
  const rig = setupProjects();
  const { host, root, create, session, call } = rig;
  const { project, lead } = create("transfer");
  function member(name: string, isolated = false) {
    const w = host.createWorkspace(name, join(root, "wt"), {
      projectId: project.id,
      role: "worker",
      isolated,
    });
    host.addAgent(w, name, "claude-opus-5-5", "", "");
    return w;
  }
  const worker = member("worker");
  writeFileSync(join(worker.cwd, "report.txt"), "private data");
  const tool = (w: typeof worker) =>
    session(w).panelTools!.tools.find((t) => t.name === "send_file");
  const send = (from: typeof worker, to: typeof worker) =>
    call(from, "send_file", { session_id: to.id, path: "report.txt" });
  return { ...rig, project, lead, worker, member, tool, send };
}

it("delivers between reporting workers once per call without waking the recipient or overwriting", async () => {
  const { member, worker, session, send, host } = setup();
  const peer = member("peer");
  const save = vi.spyOn(host, "persistWorkspace");
  const first = await send(worker, peer);
  expect(first).not.toContain("private data");
  expect(first).toContain(worker.id);
  const file = join(peer.cwd, (JSON.parse(first) as { path: string }).path);
  writeFileSync(join(worker.cwd, "report.txt"), "new");
  const next = await send(worker, peer);
  expect(readFileSync(file, "utf8")).toBe("private data");
  expect(readFileSync(join(peer.cwd, (JSON.parse(next) as { path: string }).path), "utf8")).toBe(
    "new",
  );
  expect(peer.getMessages().slice(-2)).toMatchObject(
    [first, next].map((result) => ({ kind: "system", content: "File received " + result })),
  );
  expect(save).toHaveBeenCalledTimes(2);
  expect(session(peer).sent).toEqual([]);
});

it("rejects forged arguments, absolute and escaping paths before opening any file", async () => {
  const { worker, lead, tool, host } = setup();
  const endpoint = vi.spyOn(host, "transferEndpoint");
  const send = tool(worker)!;
  expect(Object.keys(send.shape)).toEqual(["session_id", "path"]);
  expect(send.subagentRefusal).toBeTruthy();
  for (const extra of [{ source: lead.id }, { target_path: "x" }])
    await expect(
      send.handler({ session_id: "lead", path: "report.txt", ...extra }),
    ).rejects.toThrow();
  const opened = vi.fn().mockRejectedValue(Error("unexpected open"));
  endpoint.mockReturnValue(opened);
  for (const path of ["../report.txt", "C:/file", "/file", "a/../b", "a\\b"])
    await expect(send.handler({ session_id: "lead", path })).rejects.toThrow(/relative/);
  expect(opened).not.toHaveBeenCalled();
});

it("refuses unrelated, isolated, self, fake lead, archived and private recipients", async () => {
  const { host, create, member, lead, worker, tool, send, manager, project } = setup();
  const isolated = member("isolated", true);
  const other = create("other").lead;
  const fake = member("fake");
  fake.projectLink!.role = "lead";
  const archived = member("archived");
  host.archiveWorkspace(archived);
  const own = member("own");
  manager.setReporting(own.id, false);
  expect(tool(own)).toBeUndefined();
  expect(tool(isolated)).toBeUndefined();
  const endpoint = vi.spyOn(host, "transferEndpoint");
  for (const recipient of [other, isolated, fake, archived, own]) {
    await expect(send(lead, recipient)).rejects.toThrow("unavailable");
    await expect(send(worker, recipient)).rejects.toThrow("unavailable");
  }
  await expect(send(worker, worker)).rejects.toThrow("unavailable");
  await expect(send(fake, worker)).rejects.toThrow("unavailable");
  project.archivedAt = Date.now();
  await expect(send(worker, lead)).rejects.toThrow("unavailable");
  expect(endpoint).not.toHaveBeenCalled();
});

it.each(["source grant", "recipient grant", "agent", "removed", "archive", "device", "project"])(
  "cancels before commit after a change to the %s during the last write",
  async (change) => {
    const { worker, member, manager, host, tool, send, project } = setup();
    const peer = member("peer");
    const caller = worker.resolveAgent()!.info.id;
    host.addAgent(worker, "Other", "claude-opus-5-5", "", "");
    const previous = tool(worker)!;
    const endpoint = host.transferEndpoint.bind(host);
    const operations: string[] = [];
    let file = "";
    host.transferEndpoint = (w) => {
      const run = endpoint(w);
      return async (request) => {
        operations.push(request.op);
        const response = await run(request);
        if (request.op === "create") file = join(w.cwd, request.dir, request.name);
        if (request.op === "write") {
          if (change === "source grant" || change === "recipient grant") {
            const id = change === "source grant" ? worker.id : peer.id;
            manager.setReporting(id, false);
            manager.setReporting(id, true);
          } else if (change === "agent") worker.removeAgent(caller);
          else if (change === "removed") host.removeWorkspace(peer.id);
          else if (change === "archive") host.archiveWorkspace(peer);
          else if (change === "device") peer.hostId = "other";
          else manager.delete(project.id);
        }
        return response;
      };
    };
    await expect(send(worker, peer)).rejects.toThrow(/permission|unavailable/i);
    expect(operations).toEqual(["open", "create", "read", "write", "cancel"]);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
    expect(peer.getMessages().some((m) => m.content.includes("File received"))).toBe(false);
    if (change === "source grant" || change === "agent")
      await expect(previous.handler({ session_id: peer.id, path: "report.txt" })).rejects.toThrow(
        /permission|unavailable/i,
      );
  },
);
