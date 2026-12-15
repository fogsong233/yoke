import { it, expect, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localEndpoint } from "../../src/node/transfer";
import { copyFile } from "../../src/workspace/transfer";
import { ExecutionNode } from "../../src/node/execution";
import { Server } from "../../src/server/local/server";
import { FakeHost } from "./fakes";
import { checkFileTransfer } from "./transfer-probe";

it.each(["local", "remote", "portable"])(
  "routes HTTP and WebRTC through the active %s workspace",
  async (kind) => {
    const base = mkdtempSync(join(tmpdir(), "panel-transfer-"));
    const device = join(base, "device");
    mkdirSync(device);
    const token = randomBytes(32).toString("base64url");
    const secret = createHash("sha256").update(token).digest("hex");
    writeFileSync(
      join(base, "config.toml"),
      '[auth]\nusername="tester"\npassword="test"\nsession_secret="' +
        token +
        '"\n[nodes.r]\ntoken_sha256="' +
        secret +
        '"',
    );
    const server = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
    let node: ExecutionNode | undefined;
    try {
      const port = await server.listening;
      const origin = "http://127.0.0.1:" + port;
      const auth = await fetch(origin + "/login", {
        method: "POST",
        redirect: "manual",
        body: "username=tester&password=test",
      });
      const headers = { Cookie: auth.headers.get("set-cookie")!.split(";")[0] };
      const local = server["makeWorkspace"]("Local", base, "local");
      if (kind === "local") {
        await checkFileTransfer(origin, headers, local.id, base);
        return;
      }
      writeFileSync(
        join(device, "config.toml"),
        '[server]\nenabled=false\n[node]\nportable=true\nid="r"\nurl="ws://127.0.0.1:' +
          port +
          '/api/node"\ntoken="' +
          token +
          '"',
      );
      node = new ExecutionNode(device, new FakeHost());
      const source = node["source"]!;
      await vi.waitFor(() => expect(server["remote"]("r")?.libraryId).toBe(source.id));
      await source.request({ body: { type: "create_workspace", name: "Test", path: device } });
      const portable = source.snapshot().workspaces.find((w) => w.name === "Test")!;
      await vi.waitFor(() =>
        expect(server["libraries"]?.resource(portable.id, false)?.hostId).toBe("r"),
      );
      const remote = server["makeWorkspace"]("Remote", device, "r");
      const selected = kind === "portable" ? portable : remote;
      await checkFileTransfer(origin, headers, selected.id, device);
      node.close();
      node = undefined;
      await vi.waitFor(() => expect(server["remote"]("r")?.connected).toBe(false));
      const request = {
        method: "POST",
        headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ op: "create", dir: ".", name: "miss.txt", size: 0 }),
      };
      const url = origin + "/api/transfer?ws=" + selected.id;
      expect((await fetch(url, request)).status).toBe(503);
      expect(
        (
          await fetch(url, {
            ...request,
            headers: { Origin: origin, "Content-Type": "application/json" },
            redirect: "manual",
          })
        ).status,
      ).toBe(302);
      expect(existsSync(join(device, "miss.txt"))).toBe(false);
    } finally {
      node?.close();
      server.close();
      rmSync(base, { force: true, recursive: true, maxRetries: 5 });
    }
  },
);

it("isolates handles in a shared directory and closes local files with the center", async () => {
  const base = mkdtempSync(join(tmpdir(), "transfer-scope-"));
  writeFileSync(join(base, "config.toml"), "[server]\nenabled=true\n");
  const app = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
  let closed = false;
  try {
    const origin = "http://127.0.0.1:" + (await app.listening);
    const a = app["makeWorkspace"]("A", base, "local");
    const b = app["makeWorkspace"]("B", base, "local");
    const post = (ws: string, body: unknown) =>
      fetch(origin + "/api/transfer?ws=" + ws, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify(body),
      });
    const upload = await post(a.id, { op: "create", name: "foo", dir: ".", size: 3 });
    expect(upload.status).toBe(200);
    const { id } = (await upload.json()) as { id: string };
    const write = { op: "write", id, offset: 0, data: "YWJj" };
    expect((await post(b.id, write)).status).toBe(410);
    expect((await post(b.id, { op: "offer", id, route: "direct" })).status).toBe(410);
    await post(b.id, { op: "cancel", id });
    expect((await post(a.id, write)).status).toBe(200);
    const staging = () => readdirSync(base).filter((n) => n.startsWith(".transfer-"));
    expect(staging()).toHaveLength(1);
    app.close();
    closed = true;
    await vi.waitFor(() => expect(staging()).toEqual([]));
  } finally {
    if (!closed) app.close();
    rmSync(base, { force: true, recursive: true, maxRetries: 5 });
  }
});

it.each(["bytes", "offset", "checksum", "permission"])(
  "does not publish a file after a bad %s",
  async (fault) => {
    const base = mkdtempSync(join(tmpdir(), "pump-"));
    try {
      writeFileSync(join(base, "source"), randomBytes(64));
      const endpoint = localEndpoint(base, base);
      let dest = "";
      let allow = true;
      let cancelled = false;
      await expect(
        copyFile(
          async (q) => {
            const reply = await endpoint(q);
            if (reply.op === "read") {
              if (fault === "bytes") reply.data = Buffer.alloc(64).toString("base64");
              if (fault === "checksum") reply.sha256 = undefined;
            }
            return reply;
          },
          async (q) => {
            if (q.op === "create") dest = join(base, q.dir, q.name);
            if (q.op === "cancel") cancelled = true;
            const reply = await endpoint(q);
            if (reply.op === "write") {
              if (fault === "offset") reply.offset++;
              if (fault === "permission") allow = false;
            }
            return reply;
          },
          "source",
          () => {
            if (!allow) throw Error("Revoked");
          },
        ),
      ).rejects.toThrow();
      expect(dest).not.toBe("");
      expect(cancelled).toBe(true);
      expect(existsSync(dest)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
