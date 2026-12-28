import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import type { TransferEndpoint } from "agent-team-wire/protocol/transfer";
import { copyFile } from "../core/workspace/transfer";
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

it("falls back to chunked center relay when cross-device WebRTC negotiation loses the link", async () => {
  const { worker, member, host, send } = setup();
  const peer = member("peer");
  const baseEndpoint = host.transferEndpoint.bind(host);
  const ops: string[] = [];
  const sourceDevice = { id: "win-node" };
  const targetDevice = { id: "android-node" };
  host.transferEndpoint = (w) => {
    const inner = baseEndpoint(w);
    const wrapped: TransferEndpoint = async (request) => {
      ops.push(`${w === worker ? "src" : "dst"}:${request.op}`);
      const reply = await inner(request);
      if (reply.op === "open" || reply.op === "create") return { ...reply, rtc: true };
      return reply;
    };
    wrapped.peer = {
      device: w === worker ? sourceDevice : targetDevice,
      ice: (route) =>
        Promise.resolve(
          route === "direct"
            ? [{ urls: ["stun:stun.cloudflare.com:3478"] }]
            : [{ urls: ["turns:turn.example:443"], username: "u", credential: "c" }],
        ),
      command: () => Promise.resolve({ op: "lost" }),
      pool: () => Promise.resolve({ op: "lost" }),
    };
    return wrapped;
  };
  const result = await send(worker, peer);
  const parsed = JSON.parse(result) as { path: string; size: number; sha256: string };
  expect(parsed.size).toBe(Buffer.byteLength("private data"));
  expect(readFileSync(join(peer.cwd, parsed.path), "utf8")).toBe("private data");
  expect(ops).toEqual([
    "src:open",
    "dst:create",
    "src:cancel",
    "dst:cancel",
    "src:open",
    "dst:create",
    "src:read",
    "dst:write",
    "dst:commit",
  ]);

  // Consecutive transfer between the same device pair uses the fallback cooldown
  // and goes directly over Center relay without re-triggering WebRTC timeouts.
  ops.length = 0;
  const second = await send(worker, peer);
  const parsedSecond = JSON.parse(second) as { path: string; size: number; sha256: string };
  expect(readFileSync(join(peer.cwd, parsedSecond.path), "utf8")).toBe("private data");
  expect(ops).toEqual(["src:open", "dst:create", "src:read", "dst:write", "dst:commit"]);

  // An unrelated file's cooldown must never send a peer-only document to the center.
  ops.length = 0;
  const source = host.transferEndpoint(worker);
  const target = host.transferEndpoint(peer);
  const negotiate = vi.spyOn(source.peer!, "pool");
  await expect(copyFile(source, target, "report.txt", () => {}, "peer-only")).rejects.toThrow();
  expect(negotiate).toHaveBeenCalled();
  expect(ops).toEqual(["src:open", "dst:create", "src:cancel", "dst:cancel"]);

  ops.length = 0;
  delete source.peer;
  await expect(copyFile(source, target, "report.txt", () => {}, "peer-only")).rejects.toThrow(
    "A peer connection is required",
  );
  expect(ops).toEqual(["src:open", "dst:create", "src:cancel", "dst:cancel"]);
});

it("refuses center relay fallback if permissions were revoked during WebRTC negotiation", async () => {
  const { worker, member, manager, host, send } = setup();
  const peer = member("peer");
  const baseEndpoint = host.transferEndpoint.bind(host);
  const ops: string[] = [];
  const sourceDevice = { id: "win-node" };
  const targetDevice = { id: "android-node" };
  host.transferEndpoint = (w) => {
    const inner = baseEndpoint(w);
    const wrapped: TransferEndpoint = async (request) => {
      ops.push(`${w === worker ? "src" : "dst"}:${request.op}`);
      const reply = await inner(request);
      if (reply.op === "open" || reply.op === "create") return { ...reply, rtc: true };
      return reply;
    };
    wrapped.peer = {
      device: w === worker ? sourceDevice : targetDevice,
      ice: () => Promise.resolve([{ urls: ["stun:stun.cloudflare.com:3478"] }]),
      command: () => Promise.resolve({ op: "lost" }),
      pool: () => {
        manager.setReporting(peer.id, false);
        return Promise.resolve({ op: "lost" });
      },
    };
    return wrapped;
  };
  await expect(send(worker, peer)).rejects.toThrow(/unavailable/i);
  expect(ops).toEqual(["src:open", "dst:create", "src:cancel", "dst:cancel"]);
});
