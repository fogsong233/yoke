import { accessSync, constants, existsSync, lstatSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { StateDirectoryError } from "yoke-wire/local-storage";
import { isSetupPending } from "../../server/local/config/config";
import { storageLayout, upgradePending } from "../../server/local/config/storage";
import { acquireInstance } from "../../server/local/platform/instance";
import { installation } from "../runtime/bootstrap";
import { validateDesktopProfile } from "./profile";

function writableDirectory(path: string) {
  while (!existsSync(path)) {
    const parent = dirname(path);
    if (parent === path) throw Error("Directory not accessible");
    path = parent;
  }
  if (!statSync(path).isDirectory()) throw Error("Expected a directory");
  accessSync(path, constants.W_OK | constants.X_OK);
}

type Preflight = "ok" | "busy" | "unsafe" | "state_conflict" | "invalid_state" | "upgrade_pending";

export function preflight(config: string, existing: boolean, active?: string): Preflight {
  const { configPath, configDir, dataDir, bootstrap, raw } = installation({ config });
  if (!relative(configPath, bootstrap) || existing !== (raw !== undefined))
    throw Error("Invalid selection");
  if (upgradePending(dataDir)) return "upgrade_pending";
  try {
    storageLayout(dataDir);
  } catch (error) {
    if (error instanceof StateDirectoryError) return error.code;
    throw error;
  }
  if (raw !== undefined && !isSetupPending(raw) && !validateDesktopProfile(raw)) return "unsafe";
  for (const file of [configPath, bootstrap]) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Invalid settings file");
  }
  for (const path of [configDir, dataDir, dirname(bootstrap)]) writableDirectory(path);
  // The binding transaction checks the locks again after the old service stops.
  if ((!active || relative(active, dataDir)) && existsSync(join(dataDir, ".yoke.lock"))) {
    try {
      acquireInstance(dataDir)();
    } catch {
      return "busy";
    }
  }
  return "ok";
}
