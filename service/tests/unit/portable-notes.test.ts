import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { resources } from "../../../cloudflare/http";
import { diskCache } from "../../src/server/local/cache";
import { Libraries } from "../../src/server/core/libraries";
import { Source } from "../../src/node/library/source";
import { Auth } from "../../src/server/local/auth";
import { deviceFile } from "../../src/node/device-file";
import type { FileQuery } from "../../src/protocol/files";
import { HttpHandler } from "../../src/server/local/http";
import { RemoteHost } from "../../src/server/core/remote";
import { FakeHost } from "./fakes";

it.each(["self-hosted", "Cloudflare"])(
  "%s prefers workspace files over shared notes and serves cached notes offline",
  async (center) => {
    const base = mkdtempSync(join(tmpdir(), "portable-notes-"));
    writeFileSync(join(base, "config.toml"), "");
    const source = new Source(base, () => {}, new FakeHost());
    const library = new Libraries(
      diskCache(base),
      () => {},
      () => false,
      () => ({}),
    );
    onTestFinished(() => {
      source.close();
      library.close();
      rmSync(base, { recursive: true, force: true, maxRetries: 4 });
    });
    await source.request({ body: { type: "create_workspace", name: "demo", path: base } });
    const snapshot = source.snapshot();
    const project = snapshot.projects[0].id;
    const workspace = snapshot.workspaces.find((w) => w.projectLink?.role === "worker")!.id;
    const shared = join(base, ".agent-team", "projects", project, "notes");
    mkdirSync(join(base, "notes"));
    writeFileSync(join(base, "notes", "both.md"), "workspace");
    writeFileSync(join(shared, "both.md"), "project");
    writeFileSync(join(shared, "only.md"), "shared");
    const host = new RemoteHost("desktop", "Desktop", undefined, () => {});
    library.attach(host);
    host.libraryId = source.id;
    host.onLibrary!({ id: source.id, frame: { type: "library_snapshot", ...snapshot } });
    const online = vi.spyOn(host, "connected", "get").mockReturnValue(true);
    const rpc = vi
      .spyOn(host, "request")
      .mockImplementation((method, data) =>
        method === "file" ? deviceFile(data as FileQuery, base) : source.request(data),
      );
    const panel = {
      hosts: new Map([[host.id, host]]),
      resource: library.resource.bind(library),
      note: library.note.bind(library),
    };
    let origin = "https://center.invalid";
    if (center === "self-hosted") {
      const handler = new HttpHandler(
        new Auth(() => null),
        base,
        base,
        base,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => host,
        undefined,
        () => library,
      );
      const server = createServer((req, res) => handler.handle(req, res));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
      origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    }
    const get = async (file: string, owner = "ws=" + workspace) => {
      const url = origin + "/api/file?" + owner + "&path=notes/" + file;
      const response =
        center === "self-hosted"
          ? await fetch(url)
          : await resources(new Request(url) as unknown as Parameters<typeof resources>[0], panel);
      return { status: response.status, body: await response.json() };
    };
    expect(await get("both.md")).toMatchObject({ status: 200, body: { content: "workspace" } });
    expect(await get("both.md", "project=" + project)).toMatchObject({
      status: 200,
      body: { content: "project", ref: "notes/both.md" },
    });
    const note = await get("only.md");
    expect(note).toMatchObject({ status: 200, body: { content: "shared", ref: "notes/only.md" } });
    expect((await get("missing.md")).status).toBe(404);
    online.mockReturnValue(false);
    rpc.mockClear();
    expect(await get("only.md")).toEqual(note);
    expect(await get("both.md", "project=" + project)).toMatchObject({
      status: 200,
      body: { content: "project", ref: "notes/both.md" },
    });
    expect((await get("missing.md")).status).toBe(404);
    expect((await get("uncached.md")).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  },
);
