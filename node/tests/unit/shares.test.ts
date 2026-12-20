import { localEndpoint } from "../../../scripts/device-runtime";
import { it, expect, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  renameSync,
  symlinkSync,
  linkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "../../../scripts/local-center";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { DeviceShares } from "../../src/shares";
import { parseConfig } from "../../../server/local/config/config";
import { checkDeviceRouting, checkSharedDownload } from "./transfer-probe";
import { FakeHost } from "../../../server/tests/fakes";

it.each(["local", "remote"])(
  "browses and reuses a %s device without any workspace",
  async (kind) => {
    const base = mkdtempSync(join(tmpdir(), "arteam-empty-"));
    const device = join(base, "device");
    const root = join(device, "books");
    mkdirSync(root, { recursive: true });
    const token = randomBytes(32).toString("base64url");
    const secret = createHash("sha256").update(token).digest("hex");
    const twin = randomBytes(32).toString("base64url");
    const shared = "\n[node.shares.books]\npath=" + JSON.stringify(root) + '\nlabel="Library"\n';
    const auth = '[auth]\nusername="tester"\npassword="test"\nsession_secret="' + token + '"\n';
    writeFileSync(
      join(base, "config.toml"),
      auth +
        (kind === "local"
          ? shared
          : '[server]\nenabled=true\n[node]\nenabled=false\n[nodes.remote]\ntoken_sha256="' +
            secret +
            '"\n') +
        '\n[nodes.twin]\ntoken_sha256="' +
        createHash("sha256").update(twin).digest("hex") +
        '"\n',
    );
    const server = new Server(0, base, base, { AGENT_TEAM_STUN: "" });
    let node: ExecutionNode | undefined;
    const fake = new FakeHost();
    try {
      const port = await server.listening;
      const origin = "http://127.0.0.1:" + port;
      const signed = await fetch(origin + "/login", {
        method: "POST",
        redirect: "manual",
        body: "username=tester&password=test",
      });
      const headers = { Cookie: signed.headers.get("set-cookie")!.split(";")[0] };
      if (kind === "remote") {
        writeFileSync(
          join(device, "config.toml"),
          '[server]\nenabled=false\n[node]\nid="remote"\nurl="ws://127.0.0.1:' +
            port +
            '/api/node"\ntoken="' +
            token +
            '"' +
            shared,
        );
        node = new ExecutionNode(device, fake);
        await vi.waitFor(() => expect(server["remote"]("remote")?.connected).toBe(true));
      }
      const info = server["hostRegistry"].get(kind)!.getInfo();
      expect(info.shares).toMatchObject([{ id: "books", label: "Library" }]);
      expect(JSON.stringify(info)).not.toContain(root);
      expect(server["workspaces"].size).toBe(0);
      if (node)
        await checkDeviceRouting(
          origin,
          headers,
          { device: kind, version: info.shares![0].version, root },
          twin,
          () => server["remote"]("twin")?.getInfo().shares?.[0]?.version,
        );
      const revoke = node
        ? async () => {
            writeFileSync(join(device, "config.toml"), "[node.shares.\n");
            await vi.waitFor(
              () => expect(server["remote"]("remote")?.getInfo().shares).toEqual([]),
              { timeout: 4000 },
            );
          }
        : undefined;
      await checkSharedDownload(origin, headers, kind, info.shares![0].version, root, revoke);
      expect(server["workspaces"].size).toBe(0);
      expect(fake.lastSession).toBeNull();
      if (node) {
        const remote = server["remote"]("remote")!;

        const connectedNode = node;
        const previous = connectedNode["ws"];
        previous!.terminate();
        await vi.waitFor(
          () => {
            expect(connectedNode["ws"]).not.toBe(previous);
            expect(remote.connected).toBe(true);
            expect(remote.getInfo().shares).toBeDefined();
          },
          { timeout: 3000 },
        );
        expect(node["shares"].list()).toEqual([]);
      }
    } finally {
      node?.close();
      server.close();
      rmSync(base, { force: true, recursive: true, maxRetries: 5 });
    }
  },
  15000,
);

it("rejects replaced search results on preview, raw and peer open even at the same size", async () => {
  const root = mkdtempSync(join(tmpdir(), "arteam-result-"));
  const first = new AbortController();
  try {
    const shares = new DeviceShares(root, localEndpoint);
    const path = "one.txt";
    writeFileSync(join(root, path), "abc");
    shares.configure({ books: { path: root } }, first.signal);
    const ref = { share: "books", version: shares.list()[0].version };
    const result = await shares.search({
      ref,
      grant: randomUUID(),
      expires: Date.now() + 60000,
      workspaceId: "task",
      agentId: "caller",
      filter: { name: "one" },
    });
    const selected = { ...ref, revision: result.files[0].revision };
    expect(await shares.read({ ref: selected, path, raw: false })).toMatchObject({
      content: "abc",
    });
    const endpoint = shares.endpoint(selected, "b".repeat(64), first.signal);
    renameSync(join(root, path), join(root, "original.txt"));
    writeFileSync(join(root, path), "def");
    for (const raw of [false, true])
      await expect(shares.read({ ref: selected, path, raw })).rejects.toThrow();
    await expect(endpoint({ op: "open", path })).rejects.toThrow();
    expect(await shares.read({ ref, path, raw: false })).toMatchObject({ content: "def" });
  } finally {
    first.abort();
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});

it("retains a renamed share only on the original connection and drops disconnected grants", async () => {
  const root = mkdtempSync(join(tmpdir(), "arteam-scoped-"));
  const first = new AbortController(),
    next = new AbortController();
  try {
    const shares = new DeviceShares(root, localEndpoint);
    writeFileSync(join(root, "one.txt"), "abc");
    shares.configure({ books: { path: root } }, first.signal);
    const ref = { share: "books", version: shares.list()[0].version };
    const renamed = { books: { path: root, label: "Library" } };
    shares.configure(renamed, first.signal);
    expect(shares.list()).toEqual([{ id: "books", version: ref.version, label: "Library" }]);
    const original = shares.endpoint(ref, "b".repeat(64), first.signal);
    const handle = await original({ op: "open", path: "one.txt" });
    if (handle.op !== "open") throw Error("No handle");
    shares.configure(renamed, next.signal);
    await expect(original({ op: "read", id: handle.id, offset: 0 })).rejects.toThrow();
    await expect(shares.read({ ref, path: "one.txt", raw: false })).rejects.toThrow();
    first.abort();
    const fresh = { share: "books", version: shares.list()[0].version };
    expect(fresh.version).not.toBe(ref.version);
    expect(await shares.read({ ref: fresh, path: "one.txt", raw: false })).toMatchObject({
      content: "abc",
    });
    next.abort();
    expect(shares.list()).toEqual([]);
    await expect(shares.read({ ref: fresh, path: "one.txt", raw: false })).rejects.toThrow();
  } finally {
    first.abort();
    next.abort();
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});

it("requires explicit absolute shared directories and rejects a stale version", async () => {
  expect(parseConfig("").node.shares).toBeUndefined();
  expect(() => parseConfig('[node.shares.books]\npath="./relative"')).toThrow();
  const root = mkdtempSync(join(tmpdir(), "arteam-share-"));
  try {
    const folder = join(root, "books");
    mkdirSync(folder);
    const source = join(folder, "one.txt");
    writeFileSync(source, "abc");
    writeFileSync(join(root, "config.toml"), "secret");
    writeFileSync(join(folder, ".env"), "secret");
    linkSync(join(root, "config.toml"), join(folder, "copy"));
    symlinkSync(root, join(folder, "outside"), process.platform === "win32" ? "junction" : "dir");
    const connection = new AbortController();
    const shares = new DeviceShares(root, localEndpoint);
    const config = { books: { path: folder } };
    shares.configure(config, connection.signal);
    const ref = { share: "books", version: shares.list()[0].version };
    const read = (path: string) => shares.read({ ref, path, raw: false });
    expect(await read(".")).toMatchObject({ entries: [{ name: "one.txt" }] });
    for (const path of [
      "../config.toml",
      "outside/config.toml",
      ".env",
      "copy",
      source,
      "./one.txt",
      "C:/path",
      "\\\\other\\file",
    ]) {
      await expect(read(path)).rejects.toThrow();
    }
    const files = shares.endpoint(ref, "a".repeat(64), connection.signal);
    await expect(files({ op: "create", dir: ".", name: "incoming", size: 0 })).rejects.toThrow();
    const handle = await files({ op: "open", path: "one.txt" });
    if (handle.op !== "open") throw Error("No handle");
    shares.configure({}, connection.signal);
    shares.configure(config, connection.signal);
    expect(shares.list()[0].version).not.toBe(ref.version);
    await expect(read("one.txt")).rejects.toThrow();
    await expect(files({ op: "read", id: handle.id, offset: 0 })).rejects.toThrow();
    ref.version = shares.list()[0].version;
    renameSync(folder, folder + randomUUID());
    mkdirSync(folder);
    writeFileSync(source, "different");
    await expect(read("one.txt")).rejects.toThrow();
    connection.abort();
  } finally {
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});
