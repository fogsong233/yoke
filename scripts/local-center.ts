import type { Host } from "yoke-wire/protocol/host";
import type { LibraryTarget } from "../server/core/library-execution";
import type { IceOptions } from "yoke-wire/transport/ice";
import { localEndpoint, localLibraryTarget, nativeFiles } from "./device-runtime";
import { DeviceShares } from "../node/src/shares";
import { LocalHost } from "../node/src/session/host";
import { BrowserController } from "../node/src/browser/setup";
import { DeviceSurfaces } from "../node/src/surface/devices";
import { ModelDiscovery } from "../node/src/models";
import { QuotaMonitor } from "../node/src/quota";
import { LocalCenter } from "../server/local/center";
import { HarnessRuntime } from "avionics";
import { join } from "node:path";
import { harnessModels } from "../node/src/harnesses";

export class Server extends LocalCenter {
  constructor(port: number, baseDir: string, webDir: string, ice?: IceOptions) {
    super(
      port,
      baseDir,
      webDir,
      ({ baseDir, scope, ice, config, modelsChanged, hasLocalAgents }) => {
        const shares = new DeviceShares(baseDir, localEndpoint);
        const harnesses = new HarnessRuntime({
          config: () => config().harnesses,
          proxies: () => config().harnessProxy,
          directory: join(baseDir, "harnesses"),
          onChange: () => models.applyMerged(),
        });
        const models = new ModelDiscovery({
          getCodexHome: () => config().node.codex_home,
          onChange: modelsChanged,
          decorate: (catalog) => harnessModels(harnesses, catalog),
          harness: harnesses,
        });
        harnesses.prepareManaged();
        const pluginProxy = () => config().harnessProxy?.proxy ?? config().node.proxy;
        const envAllowlist = () => config().node.plugin_env_allowlist;
        const endpoint = (cwd: string, id?: string, principal?: string) =>
          localEndpoint(baseDir, cwd, scope, ice, id, principal, true);
        const targets = new WeakMap<Host, LibraryTarget>();
        const quota = new QuotaMonitor(
          () => config().accounts,
          () => config().node.codex_home,
          () => hasLocalAgents("agy"),
          undefined,
          () => hasLocalAgents("qoder"),
          () => {
            const common = config().harnessProxy?.proxy;
            if (common === false) return false;
            return common?.url ?? config().node.proxy;
          },
          harnesses,
        );
        return {
          shares,
          models,
          harnesses: {
            statuses: (config) => harnesses.statuses(config),
            install: (id) => harnesses.install(id),
            reconcile: () => {
              harnesses.prepareManaged();
              models.applyMerged();
            },
            close: () => {
              void harnesses.close();
            },
          },
          endpoint,
          libraryTarget: (host) => {
            let target = targets.get(host);
            if (!target) {
              target = localLibraryTarget(baseDir, host, endpoint, config, (limits) =>
                quota.noteCodex(limits),
              );
              targets.set(host, target);
            }
            return target;
          },
          host: (id, label) =>
            new LocalHost(
              nativeFiles.restrictDirectory,
              id,
              label,
              () => shares.list(),
              baseDir,
              () => models.models,
              () => config().harnessProxy,
              pluginProxy,
              envAllowlist,
              harnesses,
              undefined,
              () => {
                const url = config().node.proxy;
                return url ? { url } : undefined;
              },
            ),
          quota,
          browser: new BrowserController(baseDir, nativeFiles, {
            skipGlobalSideEffects: Boolean(process.env.VITEST),
          }),
          openSurface: (hostId, surfaceConfig, publish) => {
            const { direct, node } = config();
            const origin = direct?.origin ?? node.url;
            return new DeviceSurfaces(
              baseDir,
              hostId,
              surfaceConfig,
              scope,
              publish,
              nativeFiles.restrictDirectory,
              direct && origin ? { config: direct, origin } : undefined,
            );
          },
        };
      },
      ice,
    );
  }
}
