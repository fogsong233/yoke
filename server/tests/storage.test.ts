import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import TOML from "@iarna/toml";
import { bindStorage, configurationFile } from "yoke-wire/runtime-storage";
import {
  bindDirectory,
  bootstrap,
  dataTrees,
  installation,
  purge,
} from "../../scripts/runtime/bootstrap";
import { migrate } from "../../scripts/runtime/migrate";
import { isSetupPending, loadConfig, parseConfig } from "../local/config/config";
import { resolveStorage, pathOptions } from "../local/config/storage";
import { acquireInstance } from "../local/platform/instance";

const cleanup = new Set<string>();
afterEach(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
  cleanup.clear();
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "yoke-storage-"));
  cleanup.add(root);
  const env: NodeJS.ProcessEnv = { LOCALAPPDATA: root, HOME: root, XDG_CONFIG_HOME: root };
  const base = join(root, "运行 数据");
  mkdirSync(base);
  const config = join(base, "config.toml");
  const installDir = join(root, "my apps");
  return { root, env, base, config, installDir };
}
const legacy = "# retain this comment\n[server]\nhost = '127.0.0.1'\nport = 8031\n";

it("resolves a config file before resolving its relative storage paths", () => {
  const { root, env, base, config } = fixture();
  const file = join(root, "specific.toml");
  writeFileSync(file, legacy + "[storage]\ndata_dir = 'heavy'\ninstall_dir = './app'\n");
  const storage = resolveStorage({
    ...pathOptions(["--data-dir", base, "--config", file]),
    env: { ...env, YOKE_CONFIG: config },
  });
  expect(storage).toMatchObject({
    configPath: file,
    dataDir: join(root, "heavy"),
    installDir: join(root, "app"),
  });
  expect(resolveStorage({ env: { ...env, YOKE_DATA_DIR: base } }).configPath).toBe(config);
  expect(resolveStorage({ env: { ...env, AGENT_TEAM_BASE_DIR: base } }).configPath).toBe(config);
  const unbind = bindStorage(storage);
  try {
    expect(loadConfig(storage.dataDir).server.port).toBe(8031);
    expect(configurationFile(storage.dataDir, join)).toBe(file);
    expect(configurationFile(base, join)).toBe(config);
  } finally {
    unbind();
  }
});

it("keeps old files in place, never follows nested config files and stores only the config pointer", () => {
  const { root, env, base, config, installDir } = fixture();
  writeFileSync(config, legacy);
  const first = bindDirectory({ env, explicit: base, existing: true });
  expect(first.data_dir).toBe(base);
  expect(readFileSync(config, "utf8")).toBe(legacy);
  expect(TOML.parse(readFileSync(first.bootstrap, "utf8"))).toEqual({ config_path: config });
  expect(bootstrap({ env }).config_path).toBe(config);
  bindDirectory({ env, installDir });
  const preserved = readFileSync(config, "utf8");
  expect(preserved.startsWith(legacy)).toBe(true);
  expect(TOML.parse(preserved).storage).toEqual({ install_dir: installDir });
  const heavy = join(root, "other");
  mkdirSync(heavy);
  writeFileSync(join(heavy, "config.toml"), "[storage]\ndata_dir='wrong'");
  writeFileSync(config, preserved + "\ndata_dir='../other'\n");
  expect(bootstrap({ env })).toMatchObject({
    config_path: config,
    data_dir: heavy,
    install_dir: installDir,
    configured: true,
  });
  const raw = readFileSync(config, "utf8");
  bindDirectory({ env, installDir });
  expect(readFileSync(config, "utf8")).toBe(raw);
  expect(TOML.parse(readFileSync(first.bootstrap, "utf8"))).toEqual({ config_path: config });
});

it("only accepts an absolute single-field pointer and nonempty storage paths", () => {
  const { root, env, base, config, installDir } = fixture();
  const initial = bindDirectory({ env, explicit: base, installDir });
  expect(initial.configured).toBe(false);
  expect(isSetupPending(readFileSync(config, "utf8"))).toBe(true);
  writeFileSync(initial.bootstrap, TOML.stringify({ config_path: config, data_dir: root }));
  expect(() => bootstrap({ env })).toThrow();
  expect(resolveStorage({ config, env }).configPath).toBe(config);
  writeFileSync(initial.bootstrap, "config_path='relative'");
  expect(() => bootstrap({ env })).toThrow();
  for (const bad of ["  ", "bad\\u0000path"]) {
    expect(() => parseConfig('[storage]\ndata_dir="' + bad + '"')).toThrow();
    expect(() => parseConfig('[storage]\ninstall_dir="' + bad + '"')).toThrow();
  }
});

it("refuses another process, tolerates a stale PID, and does not rebind while locked", () => {
  const { env, base, config } = fixture();
  writeFileSync(config, legacy);
  writeFileSync(join(base, ".yoke-owner.json"), JSON.stringify({ pid: 2147483647 }));
  const release = acquireInstance(base);
  try {
    expect(() => bindDirectory({ env, explicit: base })).toThrow(/in use|lock/);
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const db=new (require("node:sqlite").DatabaseSync)(process.argv[1]);
      try{db.exec("BEGIN EXCLUSIVE");process.exitCode=1}
      catch(e){if(e.errcode!==5)throw e}
   `,
        join(base, ".yoke.lock"),
      ],
      { encoding: "utf8", timeout: 12000 },
    );
    expect(child.status, child.stderr).toBe(0);
  } finally {
    release();
  }
  acquireInstance(base)();
}, 20000);

it("copies all data trees byte-for-byte before redirecting, leaves the original and rejects nested targets", () => {
  const { root, env, config, base } = fixture();
  writeFileSync(config, legacy);
  for (const tree of dataTrees(base)) {
    mkdirSync(join(base, tree, "cache"), { recursive: true });
    writeFileSync(join(base, tree, "cache", "history.db"), Buffer.from([1, 8, 0, 255, 7]));
  }
  const { bootstrap: pointer } = bindDirectory({ env, explicit: base });
  const before = readFileSync(pointer, "utf8");
  const source = installation({ env });
  expect(() => migrate(source, join(base, "nested"))).toThrow(/separate/);
  const other = join(root, "busy");
  mkdirSync(other);
  writeFileSync(join(other, "file"), "do not replace");
  expect(() => migrate(source, other)).toThrow(/empty/);
  expect(readFileSync(config, "utf8")).toBe(legacy);
  const target = join(root, "new data");
  const release = acquireInstance(base);
  try {
    expect(() => migrate(source, target)).toThrow(/in use|lock/);
  } finally {
    release();
  }
  migrate(source, target);
  expect(bootstrap({ env })).toMatchObject({ data_dir: target, config_path: config });
  expect(readFileSync(pointer, "utf8")).toBe(before);
  expect(readFileSync(config, "utf8").startsWith(legacy)).toBe(true);
  for (const tree of dataTrees(base)) {
    const name = join(tree, "cache", "history.db");
    expect(readFileSync(join(target, name))).toEqual(readFileSync(join(base, name)));
  }
}, 30000);

it("purges only bound Yoke trees, never unrelated project files", () => {
  const { env, config, base, installDir } = fixture();
  writeFileSync(config, legacy);
  const { bootstrap: pointer } = bindDirectory({ env, explicit: base, installDir });
  const keep = join(base, "important");
  writeFileSync(keep, "keep");
  for (const tree of dataTrees(base)) mkdirSync(join(base, tree));
  purge({ env });
  expect(existsSync(pointer)).toBe(false);
  expect(existsSync(config)).toBe(false);
  expect(readFileSync(keep, "utf8")).toBe("keep");
  for (const tree of dataTrees(base)) expect(existsSync(join(base, tree))).toBe(false);
});

it("locks the destination and active binding, without creating a lock beside an external configuration", () => {
  const { root, env, base, config } = fixture();
  const external = join(root, "separate", "config.toml");
  const release = acquireInstance(base);
  try {
    expect(() => bindDirectory({ env, config: external, explicit: base })).toThrow(/in use|lock/);
    expect(existsSync(external)).toBe(false);
  } finally {
    release();
  }
  const result = bindDirectory({ env, config: external, explicit: base });
  expect(result.data_dir).toBe(base);
  expect(existsSync(join(root, "separate", ".yoke.lock"))).toBe(false);
  const other = join(root, "other");
  mkdirSync(other);
  writeFileSync(join(other, "config.toml"), legacy);
  const active = acquireInstance(base);
  try {
    expect(() => bindDirectory({ env, explicit: other, existing: true })).toThrow(/in use|lock/);
    expect(bootstrap({ env }).config_path).toBe(external);
  } finally {
    active();
  }
  writeFileSync(external, "broken [");
  writeFileSync(config, legacy);
  expect(bindDirectory({ env, explicit: base, existing: true }).config_path).toBe(config);
});
