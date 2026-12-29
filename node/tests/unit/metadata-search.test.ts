import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
  renameSync,
  utimesSync,
} from "node:fs";
import * as fs from "node:fs/promises";
import { allowMetadataSearch } from "../../src/metadata-search";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

let base: string;
let grant: AbortController;
const find = () => allowMetadataSearch(join(base, "config.toml"), base, grant.signal);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "arteam-metadata-"));
  grant = new AbortController();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { force: true, recursive: true, maxRetries: 5 });
});

it("returns relative candidates from a local name, size and time search without opening files", async () => {
  mkdirSync(join(base, "资料"));
  const start = Date.UTC(2026, 10, 1),
    end = Date.UTC(2026, 11, 1);
  for (const [name, size, time] of [
    ["资料/网络.PDF", 123, start],
    ["网络.pdf", 123, end],
    ["书.pdf", 123, start],
    ["网络.txt", 12, start],
    ["网络.pdf.bak", 124, start],
    ["网络(旧).pdf", 123, start - 1000],
  ] as const) {
    const f = join(base, name);
    writeFileSync(f, Buffer.alloc(size));
    utimesSync(f, new Date(time), new Date(time));
  }
  const open = vi.spyOn(fs, "open"),
    read = vi.spyOn(fs, "readFile");
  const search = find();
  const result = await search(
    { name: "网络.pdf", since: start, before: end, minBytes: 123, maxBytes: 123 },
    new AbortController().signal,
  );
  expect(result).toEqual({
    partial: false,
    files: [{ path: "资料/网络.PDF", size: 123, modified: start }],
  });
  expect(open).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("excludes service and private files, hard links, and directory links", async () => {
  const root = join(base, "root");
  mkdirSync(root);
  writeFileSync(join(root, "config.toml"), "hidden");
  writeFileSync(join(root, ".env.local"), "hidden");
  for (const name of [".yoke.lock", ".yoke-owner.json", ".yoke.lock-journal"])
    writeFileSync(join(root, name), "hidden");
  for (const dir of [".ssh", ".git", ".agent-team", ".transfer-upload"]) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, "book"), "hidden");
  }
  writeFileSync(join(base, "other"), "hidden");
  linkSync(join(base, "other"), join(root, "hardlink"));
  symlinkSync(base, join(root, "outside"), process.platform === "win32" ? "junction" : "dir");
  writeFileSync(join(root, "safe"), "only");
  const search = allowMetadataSearch(join(root, "config.toml"), root, grant.signal);
  const result = await search({ minBytes: 1 }, new AbortController().signal);
  expect(result.files.map((f) => f.path)).toEqual(["safe"]);
  expect(result.partial).toBe(false);
  expect(JSON.stringify(result)).not.toContain(base);
});

it("pins a folder before execution, rejects replacement and never reports its local path", async () => {
  const path = join(base, "books");
  mkdirSync(path);
  const run = allowMetadataSearch(join(base, "config.toml"), path, grant.signal);
  renameSync(path, join(base, "renamed"));
  mkdirSync(path);
  writeFileSync(join(path, "book"), "new");
  await expect(run({ name: "book" }, new AbortController().signal)).rejects.toThrow(
    /^Folder unavailable$/,
  );
  expect(() => allowMetadataSearch(join(base, "config.toml"), ".", grant.signal)).toThrow();
  expect(() =>
    allowMetadataSearch(join(base, "config.toml"), join(base, "missing"), grant.signal),
  ).toThrow(/^Folder unavailable$/);
});

it.each(["cancel", "revoke"])("discards candidates on %s during enumeration", async (kind) => {
  writeFileSync(join(base, "book"), "");
  const run = find();
  const cancel = new AbortController();
  const real = fs.lstat;
  const stat = vi.spyOn(fs, "lstat").mockImplementation(async (file, opts) => {
    const value = await real(file, opts);
    if (file === join(base, "book")) (kind === "revoke" ? grant : cancel).abort();
    return value;
  });
  await expect(run({ name: "book" }, cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(stat).toHaveBeenCalled();
  const again = run({ name: "book" }, new AbortController().signal);
  if (kind === "cancel") expect((await again).files).toHaveLength(1);
  else await expect(again).rejects.toMatchObject({ name: "AbortError" });
});

it("caps depth and result count and distinguishes partial results from no matches", async () => {
  const dir = join(base, ...Array<string>(14).fill("deep"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hidden-by-depth"), "");
  const run = find();
  const signal = new AbortController().signal;
  expect(await run({ name: "hidden-by-depth" }, signal)).toEqual({ files: [], partial: true });
  for (let i = 0; i < 105; i++) writeFileSync(join(base, "match" + i), "");
  const many = await run({ name: "match" }, signal);
  expect(many.partial).toBe(true);
  expect(many.files).toHaveLength(100);
});
it("rejects ambiguous, unbounded and invalid filters before a folder scan", async () => {
  const search = find();
  const open = vi.spyOn(fs, "opendir");
  for (const q of [
    {},
    { name: " " },
    { name: "../secret" },
    { name: "x".repeat(400) },
    { minBytes: -1 },
    { maxBytes: NaN },
    { minBytes: 5, maxBytes: 4 },
    { since: 200, before: 200 },
  ]) {
    await expect(search(q, new AbortController().signal)).rejects.toThrow(/filter/);
  }
  expect(open).not.toHaveBeenCalled();
});
