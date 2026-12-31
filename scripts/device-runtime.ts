import type { Host } from "yoke-wire/protocol/host";
import { ExecutionNode as Device } from "../node/src/execution";
import type { ModelDiscoveryOptions } from "../node/src/models";
import { createFileEndpoint } from "../node/src/transfer/endpoint";
import { LocalHost } from "../node/src/session/host";
import type { DeviceServices } from "../node/src/runtime";
import { loadConfig } from "../server/local/config/config";
import { scopedSettings, SettingsError } from "../server/local/config/settings";
import { isHarnessRequest } from "yoke-wire/protocol/harness";
import { ZodError } from "zod";
import {
  closeHistory,
  historyOf,
  loadSettings,
  saveSettings,
} from "../server/local/workspace/state";
import { SystemMonitor } from "../server/local/system";
import { Source } from "../server/local/library/source";
import {
  makePrivate,
  restrictDirectory,
  writePrivateFile,
} from "../server/local/platform/private-files";
import { read } from "../server/local/project/local-files";
import { boardRef, findBySuffix, resolveProjectPath } from "../server/local/project/paths";
import { completeDirs, resolveWorkspacePath } from "../server/local/repo/dirs";
import { changes, fileDiff } from "../server/local/repo/diff";
import { resolveFilePath, readFileView } from "../server/local/repo/files";
import {
  getPrInfo,
  gitCommitsSince,
  gitHead,
  gitStatus,
  gitWorktrees,
  repositoryRoot,
} from "../server/local/repo/git";
import { openInVSCode } from "../server/local/repo/vscode";

export const nativeFiles = { makePrivate, restrictDirectory, writePrivateFile, read };
export const localEndpoint = createFileEndpoint(nativeFiles);
export const deviceRepository = {
  completeDirs,
  resolveWorkspacePath,
  gitHead,
  gitCommitsSince,
  gitStatus,
  gitWorktrees,
  getPrInfo,
  repositoryRoot,
  resolveFilePath,
  readFileView,
  fileDiff,
  changes,
  openInVSCode,
  resolveProjectPath,
  findBySuffix,
  boardRef,
};

export function libraryFiles(base: string) {
  return (cwd: string, scope: AbortSignal, id?: string, principal?: string) =>
    localEndpoint(base, cwd, scope, undefined, id, principal, true);
}

export function openSource(
  base: string,
  publish: ConstructorParameters<typeof Source>[1],
  host: Host = new LocalHost(
    restrictDirectory,
    "local",
    "Local",
    undefined,
    base,
    undefined,
    undefined,
    () => {
      try {
        return loadConfig(base).node.proxy;
      } catch {
        return undefined;
      }
    },
  ),
  subscribed = true,
  noteQuota?: ConstructorParameters<typeof Source>[5],
) {
  return new Source(base, publish, host, libraryFiles(base), subscribed, noteQuota);
}

const services: DeviceServices = {
  files: nativeFiles,
  localEndpoint,
  repo: deviceRepository,
  loadConfig,
  loadDefaultAccount: (base) => loadSettings(base).defaultAccount ?? null,
  saveDefaultAccount: (base, account) =>
    saveSettings(base, { ...loadSettings(base), defaultAccount: account }),
  settings: async (base, body, models, harnesses) => {
    try {
      return await scopedSettings(base, "device", body, models, harnesses);
    } catch (error) {
      if (!isHarnessRequest(body)) throw error;
      if (error instanceof SettingsError) {
        return {
          harnessError:
            error.status === 403 ? "forbidden" : error.status === 409 ? "conflict" : "invalid",
        };
      }
      return {
        harnessError:
          error instanceof ZodError || error instanceof SyntaxError ? "invalid" : "failed",
      };
    }
  },
  system: () => new SystemMonitor(),
  usageOutbox: (base) => historyOf(base).usageOutbox(),
  closeUsageOutbox: closeHistory,
  openSource: (base, publish, host, noteQuota) => openSource(base, publish, host, false, noteQuota),
};

export class ExecutionNode extends Device {
  constructor(base: string, host?: Host, options?: ModelDiscoveryOptions) {
    super(base, services, host, options);
  }
}
