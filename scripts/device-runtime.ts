import type { Host } from "yoke-wire/protocol/host";
import { ExecutionNode as Device } from "../node/src/execution";
import type { ModelDiscoveryOptions } from "../node/src/models";
import { createFileEndpoint } from "../node/src/transfer/endpoint";
import { FingerprintExecution } from "../node/src/session/fingerprint";
import { LocalHost } from "../node/src/session/host";
import { RemoteExecutionSessions } from "../node/src/session/remote-execution";
import { deviceFile } from "../node/src/repo/device-file";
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
import type { LibraryTarget } from "../server/core/library-execution";
import type { AppConfig } from "../server/local/config/config";
import { sessionEnvironment } from "yoke-wire/environment";
import { libraryExecution } from "yoke-wire/protocol/library";
import { turnTelemetry, type FingerprintProgressListener } from "yoke-wire/protocol/usage";
import type { RateLimitSnapshot } from "yoke-wire/protocol/session";
import type { TransferEndpoint } from "yoke-wire/protocol/transfer";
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

export function localLibraryTarget(
  base: string,
  host: Host,
  endpoint: (cwd: string, id?: string, principal?: string) => TransferEndpoint,
  config: () => AppConfig,
  noteQuota: (limits: RateLimitSnapshot) => void,
): LibraryTarget {
  const listeners = new Map<string, (method: string, payload: unknown) => unknown>();
  const sessions = new RemoteExecutionSessions(base, host, {
    environment: (session, account) =>
      sessionEnvironment(
        config(),
        loadSettings(base).defaultAccount ?? null,
        session.model ?? "",
        account,
        session.backend,
      ),
    onQuota: noteQuota,
    onRestore: (id, session, current) => {
      session.on("turnTelemetry", (raw, pricing) => {
        const turn = turnTelemetry.safeParse(raw).data;
        if (turn && current())
          void Promise.resolve(
            listeners.get(id)?.("node_sync_usage", { id, agentId: id, turn, pricing }),
          ).catch(() => {});
      });
    },
    notify: (method, payload) => {
      const { id } = payload as { id: string };
      listeners.get(id)?.(method, payload);
    },
    call: async (method, payload) => {
      const listener = listeners.get(payload.id);
      if (!listener) throw Error("Session unavailable");
      return (await listener(method, payload)) as string;
    },
  });
  const progress = new Map<string, FingerprintProgressListener>();
  const fingerprint = new FingerprintExecution(
    host,
    (id) => sessions.get(id)?.s.getState().config,
    (model) => {
      const endpoints = config().modelProbes;
      return endpoints && Object.hasOwn(endpoints, model) ? endpoints[model] : undefined;
    },
    (model, backend) =>
      backend
        ? sessionEnvironment(
            config(),
            loadSettings(base).defaultAccount ?? null,
            model,
            undefined,
            backend,
          )
        : undefined,
  );
  return {
    watchFingerprint: (runId, listener) => {
      progress.set(runId, listener);
      return () => progress.delete(runId);
    },
    info: () => {
      const info = host.getInfo();
      const settings = config();
      return {
        id: info.id,
        label: info.label,
        taskChat: info.taskChat ? true : undefined,
        codexOnly: info.codexOnly ? true : undefined,
        models: info.models,
        accounts: Object.keys(settings.accounts),
        projects: settings.projects,
        defaultAccount: loadSettings(base).defaultAccount ?? null,
      };
    },
    online: () => host.connected,
    attach: (id, receive) => {
      listeners.set(id, receive);
      return () => listeners.delete(id);
    },
    request: async (method, input, timeoutMs) => {
      switch (method) {
        case "restore":
        case "restore_task":
        case "action":
        case "destroy":
          return sessions.handle(method, input);
      }
      const command = libraryExecution.shape.command.parse({ method, payload: input });
      switch (command.method) {
        case "fingerprint_rpc":
          return fingerprint.handle(
            command.payload,
            timeoutMs === undefined ? new AbortController().signal : AbortSignal.timeout(timeoutMs),
            (value) => progress.get(command.payload.runId)?.(value),
          );
        case "resolve": {
          const cwd = resolveWorkspacePath(command.payload.cwd, { root: command.payload.root });
          if (!cwd) throw Error("Not a directory");
          return { cwd, root: repositoryRoot(cwd) };
        }
        case "file":
          return deviceFile({ ...command.payload, project: false }, base, deviceRepository);
        case "trees":
          return gitWorktrees(command.payload.cwd);
        case "git":
          return gitStatus(command.payload.cwd);
        case "pr":
          return getPrInfo(command.payload.cwd, command.payload.branch);
        case "head":
          return gitHead(command.payload.cwd);
        case "since":
          return gitCommitsSince(command.payload.cwd, command.payload.commit);
        case "transfer":
          return endpoint(
            command.payload.cwd,
            command.payload.id,
            command.payload.principal,
          )(command.payload.request);
        case "rtc":
          return endpoint(
            command.payload.cwd,
            command.payload.id,
            command.payload.principal,
          ).peer?.command(command.payload.command);
        default:
          throw Error("Unsupported library device operation");
      }
    },
  };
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
    () => loadConfig(base).harnessProxy,
    () => {
      try {
        return loadConfig(base).node.proxy;
      } catch {
        return undefined;
      }
    },
    undefined,
    undefined,
    undefined,
    () => {
      const url = loadConfig(base).node.proxy;
      return url ? { url } : undefined;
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
