import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join, isAbsolute, dirname } from "node:path";
import { parseArgs } from "node:util";
import TOML from "@iarna/toml";
import { z } from "zod";
import { storagePlan } from "yoke-wire/kernel/storage";
import { storageAdapter } from "yoke-wire/local-storage";

export const { storageLayout, statePath, resolveInbox } = storageAdapter(lstatSync, join);

export const upgradeStagingName = ".yoke-upgrade";
export const managerLockName = ".yoke-manager.lock";
export function upgradePending(base: string) {
  return !!lstatSync(join(base, upgradeStagingName), { throwIfNoEntry: false });
}

export const directory = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes("\0"), "Invalid path");
export const storageSchema = z.strictObject({
  data_dir: directory.optional(),
  install_dir: directory.optional(),
});
export const pointerSchema = z.strictObject({ config_path: directory.refine(isAbsolute) });
export type StorageFields = z.infer<typeof storageSchema>;

export function readOptional(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function bootstrapFile(env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME || homedir();
  return process.platform === "win32"
    ? join(
        env.LOCALAPPDATA || join(env.USERPROFILE || homedir(), "AppData", "Local"),
        "Yoke",
        "bootstrap.toml",
      )
    : join(env.XDG_CONFIG_HOME || join(home, ".config"), "yoke", "bootstrap.toml");
}
export function defaultDataDirectory(env: NodeJS.ProcessEnv = process.env) {
  return process.platform === "win32"
    ? join(dirname(bootstrapFile(env)), "data")
    : join(env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share"), "yoke");
}

export function pathOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { config: { type: "string" }, "data-dir": { type: "string" } },
    strict: false,
    allowPositionals: true,
  });
  return {
    config: directory.optional().parse(values.config),
    explicit: directory.optional().parse(values["data-dir"]),
  };
}

export interface StorageOptions {
  config?: string;
  explicit?: string;
  fallback?: string;
  env?: NodeJS.ProcessEnv;
}
const configAt = (base?: string) =>
  base === undefined ? undefined : resolve(directory.parse(base), "config.toml");
const absolute = (value?: string) =>
  value === undefined ? undefined : resolve(directory.parse(value));

export function locateConfiguration(options: StorageOptions = {}) {
  const env = options.env ?? process.env;
  const bootstrap = bootstrapFile(env);
  const candidates = {
    config: absolute(options.config),
    explicit: configAt(options.explicit),
    yokeConfig: absolute(env.YOKE_CONFIG || undefined),
    yoke: configAt(env.YOKE_DATA_DIR || undefined),
    legacy: configAt(env.AGENT_TEAM_BASE_DIR || undefined),
    fallback: resolve(options.fallback ?? process.cwd(), "config.toml"),
  };
  const selected = !!(
    candidates.config ||
    candidates.explicit ||
    candidates.yokeConfig ||
    candidates.yoke ||
    candidates.legacy
  );
  const raw = selected ? undefined : readOptional(bootstrap);
  const pointer = raw === undefined ? undefined : pointerSchema.parse(TOML.parse(raw));
  const configPath = storagePlan({ ...candidates, bootstrap: pointer });
  return { configPath, configDir: dirname(configPath), bootstrap, bound: selected || !!pointer };
}

export function resolveStorage(options: StorageOptions = {}) {
  const location = locateConfiguration(options);
  const raw = readOptional(location.configPath);
  const doc = raw === undefined ? undefined : TOML.parse(raw);
  const fields = storageSchema.parse(doc?.storage ?? {});
  const dataDir = resolve(location.configDir, fields.data_dir ?? ".");
  const installDir = fields.install_dir
    ? resolve(location.configDir, fields.install_dir)
    : undefined;
  return { ...location, dataDir, installDir, raw };
}
