import TOML from "@iarna/toml";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { dataTrees, installation } from "../../scripts/runtime/bootstrap";
import { migrate } from "../../scripts/runtime/migrate";
import { patchStorage } from "../local/config/settings";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const roots: string[] = [];
afterEach(() => {
  vi.mocked(fs.renameSync).mockReset();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(storage: string) {
  const root = fs.mkdtempSync(join(tmpdir(), "yoke-migration-"));
  roots.push(root);
  const config = join(root, "config.toml");
  const raw = storage + " # keep this comment\r\n[server]\r\nport = 8021\r\n";
  fs.writeFileSync(config, raw);
  const source = installation({ config, env: {} });
  for (const name of dataTrees(source.dataDir)) {
    fs.mkdirSync(join(source.dataDir, name), { recursive: true });
    fs.writeFileSync(join(source.dataDir, name, "keep"), name);
  }
  return { root, config, raw, source, target: join(root, "new data") };
}

it.each([
  "storage = { data_dir = 'old', install_dir = 'app' }",
  "\"storage\".\"data_dir\" = 'old'\r\nstorage.install_dir = 'app'",
])("migrates a configuration using %s without adding another storage table", (storage) => {
  const { root, config, source, target } = fixture(storage);
  migrate(source, target);
  const next = fs.readFileSync(config, "utf8");
  expect(next).toContain("install_dir = 'app'");
  expect(next).toContain(" # keep this comment\r\n[server]\r\nport = 8021\r\n");
  expect(installation({ config, env: {} })).toMatchObject({
    dataDir: fs.realpathSync.native(target),
    installDir: join(root, "app"),
  });
});

it.each(["storage = { }", "storage = { data_dir = 'old' }", "storage.data_dir = 'old'"])(
  "inserts missing fields and updates existing ones in %s",
  (storage) => {
    const changes = { data_dir: "new path", install_dir: "D:\\Yoke" };
    const next = patchStorage(storage + " # retain\r\n[server]\r\n", changes);
    expect(TOML.parse(next).storage).toEqual(changes);
    expect(next).toContain(" # retain\r\n[server]\r\n");
  },
);

it.each(["publish", "config"])("allows retry after a failed %s rename", async (step) => {
  const { config, raw, source, target } = fixture("[storage]\ndata_dir = 'old'");
  const actual = await vi.importActual<typeof fs>("node:fs");
  const failedPath = step === "config" ? config : join(target, "uploads");
  vi.mocked(fs.renameSync).mockImplementation((from, to) => {
    if (to === failedPath) throw Error("Injected rename failure");
    actual.renameSync(from, to);
  });
  expect(() => migrate(source, target)).toThrow("Injected rename failure");
  expect(fs.readFileSync(config, "utf8")).toBe(raw);
  expect(fs.readdirSync(target).filter((name) => name !== ".yoke.lock")).toEqual([]);
  vi.mocked(fs.renameSync).mockReset();
  migrate(source, target);
  for (const name of dataTrees(source.dataDir)) {
    expect(fs.readFileSync(join(source.dataDir, name, "keep"), "utf8")).toBe(name);
    expect(fs.readFileSync(join(target, name, "keep"), "utf8")).toBe(name);
  }
});
