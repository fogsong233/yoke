import type { IceOptions } from "agent-team-wire/transport/ice";
import { localEndpoint, nativeFiles } from "./device-runtime";
import { DeviceShares } from "../node/src/shares";
import { LocalHost } from "../node/src/session/host";
import { BrowserController } from "../node/src/browser/setup";
import { DesktopSurface } from "../node/src/browser/surface";
import { ModelDiscovery } from "../node/src/models";
import { QuotaMonitor } from "../node/src/quota";
import { LocalCenter } from "../server/local/center";

export class Server extends LocalCenter {
  constructor(port: number, baseDir: string, webDir: string, ice?: IceOptions) {
    super(
      port,
      baseDir,
      webDir,
      ({ baseDir, scope, ice, config, modelsChanged, hasLocalAgents }) => {
        const shares = new DeviceShares(baseDir, localEndpoint);
        const models = new ModelDiscovery({
          getCodexHome: () => config().node.codex_home,
          onChange: modelsChanged,
        });
        const pluginProxy = () => config().harnessProxy?.proxy ?? config().node.proxy;
        const envAllowlist = () => config().node.plugin_env_allowlist;
        return {
          shares,
          models,
          endpoint: (cwd, id, principal) =>
            localEndpoint(baseDir, cwd, scope, ice, id, principal, true),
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
            ),
          quota: new QuotaMonitor(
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
          ),
          browser: new BrowserController(baseDir, nativeFiles, {
            skipGlobalSideEffects: Boolean(process.env.VITEST),
          }),
          openSurface: (hostId, config, publish, failed) =>
            new DesktopSurface(
              baseDir,
              hostId,
              config,
              scope,
              publish,
              failed,
              nativeFiles.restrictDirectory,
            ),
        };
      },
      ice,
    );
  }
}
