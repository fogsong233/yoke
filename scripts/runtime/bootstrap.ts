import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import TOML from "@iarna/toml";
import { isSetupPending } from "../../server/local/config/config";
import { patchStorage } from "../../server/local/config/settings";
import {
  defaultDataDirectory,
  directory,
  pointerSchema,
  readOptional,
  resolveStorage,
  storageSchema,
  storageLayout,
  type StorageFields,
  type StorageOptions,
} from "../../server/local/config/storage";
import { writePrivateFile } from "../../server/local/platform/private-files";
import { acquireInstance } from "../../server/local/platform/instance";

export { resolveStorage };
export function dataTrees(base: string) {
  return [storageLayout(base).name, "uploads", "profiles"] as const;
}
export type Location = ReturnType<typeof resolveStorage>;

export function installation(options: StorageOptions = {}) {
  return resolveStorage({ fallback: defaultDataDirectory(options.env), ...options });
}

export function bootstrap(options: StorageOptions = {}) {
  const { configPath, configDir, dataDir, installDir, bootstrap, bound, raw } =
    installation(options);
  return {
    config_path: configPath,
    config_dir: configDir,
    data_dir: dataDir,
    install_dir: installDir,
    bootstrap,
    bound,
    configured: raw !== undefined && !isSetupPending(raw),
  };
}

function verifyFile(file: string, previous: string | undefined) {
  if (readOptional(file) !== previous)
    throw Error("Storage configuration changed during operation");
  if (previous !== undefined) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("Linked configuration cannot be modified");
  }
}
export function updateStorage(current: Location, changes: StorageFields) {
  const { configPath, raw } = current;
  const values = storageSchema.parse(changes);
  const text = raw === undefined ? TOML.stringify({ storage: values }) : patchStorage(raw, values);
  const parsed = storageSchema.parse(TOML.parse(text).storage);
  if (
    (changes.data_dir !== undefined && parsed.data_dir !== changes.data_dir) ||
    (changes.install_dir !== undefined && parsed.install_dir !== changes.install_dir)
  )
    throw Error("Failed to verify storage configuration");
  if (raw !== text) writePrivateFile(configPath, text, () => verifyFile(configPath, raw));
}

export function bindDirectory(
  options: StorageOptions & { installDir?: string; existing?: boolean } = {},
) {
  const selected = installation(options);
  const { configPath, bootstrap: file } = selected;
  if (!relative(configPath, file)) throw Error("Bootstrap cannot be the configuration file");
  if (options.existing && selected.raw === undefined) throw Error("No existing configuration");
  const pointer = readOptional(file);
  const current = pointer === undefined ? undefined : pointerSchema.parse(TOML.parse(pointer));
  let previous: Location | undefined;
  if (current && relative(configPath, current.config_path)) {
    try {
      previous = installation({ config: current.config_path, env: options.env });
    } catch (error) {
      // An explicitly selected valid config can recover a broken previous one.
      if (!options.config && !options.explicit) throw error;
    }
  }
  const installDir = options.installDir
    ? resolve(directory.parse(options.installDir))
    : (selected.installDir ?? previous?.installDir);
  const dataDir =
    options.config && options.explicit
      ? resolve(directory.parse(options.explicit))
      : selected.dataDir;
  const changes: StorageFields = {};
  if (installDir && installDir !== selected.installDir) changes.install_dir = installDir;
  if (relative(selected.dataDir, dataDir)) changes.data_dir = dataDir;
  const roots = [dataDir];
  for (const location of [selected, previous]) {
    if (location?.raw !== undefined && roots.every((root) => relative(root, location.dataDir)))
      roots.push(location.dataDir);
  }
  const locks: (() => void)[] = [];
  try {
    for (const root of roots) locks.push(acquireInstance(root));
    if (readOptional(configPath) !== selected.raw || readOptional(file) !== pointer)
      throw Error("Storage configuration changed during operation");
    if (selected.raw === undefined || Object.keys(changes).length) updateStorage(selected, changes);
    const next = pointerSchema.parse({ config_path: configPath });
    if (current?.config_path !== next.config_path)
      writePrivateFile(file, TOML.stringify(next), () => verifyFile(file, pointer));
  } finally {
    for (const unlock of locks.reverse()) unlock();
  }
  return bootstrap({ config: configPath, env: options.env });
}

export function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

export function purge(options: StorageOptions = {}) {
  const source = installation(options);
  const { dataDir, configPath, bootstrap: file, raw } = source;
  if (
    !source.bound ||
    !raw ||
    !source.installDir ||
    pointerSchema.parse(TOML.parse(readFileSync(file, "utf8"))).config_path !== configPath
  )
    throw Error("Refusing to purge an unbound configuration");
  const root = realpathSync.native(dataDir);
  if (root === parse(root).root || !relative(root, homedir()) || relative(root, dataDir))
    throw Error("Unsafe data directory");
  const release = acquireInstance(root);
  try {
    verifyFile(configPath, raw);
    const trees = dataTrees(root)
      .map((name) => join(root, name))
      .filter((path) => existsSync(path));
    for (const tree of trees) {
      if (
        !lstatSync(tree).isDirectory() ||
        relative(realpathSync.native(tree), tree) ||
        !contains(root, tree) ||
        contains(tree, configPath) ||
        contains(tree, file) ||
        contains(tree, source.installDir)
      )
        throw Error("Unsafe Yoke data tree");
    }
    for (const tree of trees) rmSync(tree, { recursive: true });
    unlinkSync(configPath);
    unlinkSync(file);
  } finally {
    release();
  }
}
