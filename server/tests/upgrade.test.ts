import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { currentState, legacyState } from "yoke-wire/state-names";
import { afterEach, expect, it, vi } from "vitest";
import { installation } from "../../scripts/runtime/bootstrap";
import { upgrade } from "../../scripts/runtime/upgrade";
import { acquireInstance } from "../local/platform/instance";
import { storageLayout, upgradeStagingName } from "../local/config/storage";
import { ProjectStore } from "../local/project/store";
import {
  closeHistory,
  historyFile,
  loadAll,
  saveIndex,
  saveWorkspace,
} from "../local/workspace/state";
import { resolveFilePath } from "../local/repo/files";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const roots: string[] = [];
afterEach(() => {
  vi.mocked(fs.renameSync).mockReset();
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function sample(legacy = false) {
  const base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "yoke-upgrade-")));
  roots.push(base);
  const config = join(base, "config.toml");
  fs.writeFileSync(config, "[server]\nhost = '127.0.0.1'\n");
  const from = join(base, legacyState);
  const to = join(base, currentState);
  if (legacy) fs.mkdirSync(from);
  return { base, from, to, location: installation({ config }) };
}

it.each([false, true])("uses the selected state directory (legacy %s) for writes", (legacy) => {
  const { base, from, to } = sample(legacy);
  expect(storageLayout(base).kind).toBe(legacy ? "legacy" : "new");
  const store = new ProjectStore(base);
  const project = store.create("Example", base);
  saveIndex(base, []);
  expect(new ProjectStore(base).get(project.id)).toEqual(project);
  expect(fs.existsSync(join(legacy ? from : to, "cache", "index.json"))).toBe(true);
  expect(fs.existsSync(legacy ? to : from)).toBe(false);
});

it("rejects a data directory with two state roots before starting or migrating", () => {
  const { base, to, location } = sample(true);
  fs.mkdirSync(to);
  expect(() => acquireInstance(base)).toThrow(/Both .* exist/);
  expect(() => upgrade(location)).toThrow(/Both .* exist/);
});

it("verifies and moves history and projects, preserving the original during a dry run", () => {
  const { base, from, to, location } = sample(true);
  const cwd = join(from, "tasks", "example");
  fs.mkdirSync(cwd, { recursive: true });
  const oldPath =
    process.platform === "win32"
      ? ["/", cwd[0].toLowerCase(), cwd.slice(2).split("\\").join("/")].join("")
      : cwd;
  const project = new ProjectStore(base).create("Example", oldPath);
  const content = `keep this literal path: ${legacyState}/tasks/example`;
  saveWorkspace(base, {
    id: "workspace",
    name: "Example",
    project: "Example",
    hostId: "local",
    createdAt: 10,
    cwd: [legacyState, "tasks", "example"].join("/"),
    agents: [],
    messages: [
      { id: "message", kind: "user", agentId: null, content, timestamp: 10, status: "done" },
    ],
  });
  saveIndex(base, ["workspace"]);
  closeHistory(base);
  const database = fs.readFileSync(historyFile(base));
  expect(upgrade(location, true)).toMatchObject({
    status: "ready",
    databases_checked: ["history.db"],
    metadata_files_updated: 2,
  });
  expect(fs.readFileSync(historyFile(base))).toEqual(database);
  expect(fs.existsSync(to)).toBe(false);
  expect(upgrade(location)).toMatchObject({ status: "upgraded", state_dir: to });
  expect(fs.existsSync(from)).toBe(false);
  const inbox = [legacyState, "inbox", "e16e8b47-8989-42ba-ae32-d28c41a8768b", "report.pdf"].join(
    "/",
  );
  expect(resolveFilePath(base, inbox)).toBe(
    join(to, "inbox", "e16e8b47-8989-42ba-ae32-d28c41a8768b", "report.pdf"),
  );
  expect(new ProjectStore(base).get(project.id)?.root).toBe(join(to, "tasks", "example"));
  expect(loadAll(base)[0]).toMatchObject({
    cwd: [currentState, "tasks", "example"].join("/"),
    messages: [{ id: "message", content }],
  });
  closeHistory(base);
  expect(upgrade(location)).toMatchObject({ status: "already-upgraded" });
});

it("leaves corrupt history in place and refuses to migrate a running instance", () => {
  const { base, to, location } = sample(true);
  const release = acquireInstance(base);
  try {
    expect(() => upgrade(location)).toThrow(/in use|Cannot lock/);
  } finally {
    release();
  }
  const file = historyFile(base);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, "corrupt");
  expect(() => upgrade(location)).toThrow(/SQLite integrity check failed/);
  expect(fs.readFileSync(file, "utf8")).toBe("corrupt");
  expect(fs.existsSync(to)).toBe(false);
});

it("restores the original after a failed publish and after interruption between renames", async () => {
  const { base, from, to, location } = sample(true);
  fs.writeFileSync(join(from, "keep"), "source");
  const actual = await vi.importActual<typeof fs>("node:fs");
  vi.mocked(fs.renameSync).mockImplementation((a, b) => {
    if (b === to) throw Error("Injected publication failure");
    actual.renameSync(a, b);
  });
  expect(() => upgrade(location)).toThrow("Injected publication failure");
  expect(fs.readFileSync(join(from, "keep"), "utf8")).toBe("source");
  vi.mocked(fs.renameSync).mockReset();
  const staging = join(base, upgradeStagingName);
  fs.mkdirSync(staging);
  fs.writeFileSync(join(staging, "transaction.json"), '{"kind":"yoke-state-upgrade","version":1}');
  fs.renameSync(from, join(staging, "original"));
  expect(() => acquireInstance(base)).toThrow(/upgrade is pending/);
  expect(upgrade(location)).toMatchObject({ status: "upgraded" });
  expect(fs.readFileSync(join(to, "keep"), "utf8")).toBe("source");
  expect(fs.existsSync(staging)).toBe(false);
});

it("keeps an unrecognized staging directory and does not move its state", () => {
  const { base, from, to, location } = sample(true);
  const staging = join(base, upgradeStagingName, "staged");
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(join(staging, "local-file.txt"), "keep");
  expect(() => upgrade(location)).toThrow(/Unrecognized state upgrade directory/);
  expect(fs.readFileSync(join(staging, "local-file.txt"), "utf8")).toBe("keep");
  expect(fs.existsSync(from)).toBe(true);
  expect(fs.existsSync(to)).toBe(false);
});

it("refuses to move a state tree that contains the real configuration file", () => {
  const { base, from, to } = sample(true);
  const config = join(from, "configs");
  fs.mkdirSync(config);
  fs.writeFileSync(join(config, "config.toml"), `[storage]\ndata_dir = '${base}'\n`);
  const alias = join(base, "alias");
  fs.symlinkSync(config, alias, process.platform === "win32" ? "junction" : "dir");
  expect(() => upgrade(installation({ config: join(alias, "config.toml") }))).toThrow(
    /outside the state tree/,
  );
  expect(fs.existsSync(join(alias, "config.toml"))).toBe(true);
  expect(fs.existsSync(to)).toBe(false);
});
