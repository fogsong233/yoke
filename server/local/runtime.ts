import { bindStorage } from "yoke-wire/runtime-storage";
import { pathOptions, resolveStorage } from "./config/storage";
import { acquireInstance } from "./platform/instance";
import type { IceOptions } from "yoke-wire/transport/ice";
import * as path from "path";
import { isSetupPending, loadConfig, type AppConfig } from "./config/config";

export let port = resolveServerPort({ server: {} });
export const {
  dataDir: baseDir,
  configDir,
  configPath,
} = resolveStorage(pathOptions(process.argv.slice(2)));
export let webDir = resolveServerWebDir({ server: {} });

export function resolveServerPort(
  config: Pick<AppConfig, "server">,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (config.server.port !== undefined) return config.server.port;
  return parseInt(env.YOKE_PORT ?? env.AGENT_TEAM_PORT ?? "9800", 10);
}

export function resolveServerHost(
  config: Pick<AppConfig, "server">,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return config.server.host ?? ((env.YOKE_HOST ?? env.AGENT_TEAM_HOST) || "0.0.0.0");
}

export function resolveServerWebDir(
  config: Pick<AppConfig, "server">,
  configBaseDir = baseDir,
  env: NodeJS.ProcessEnv = process.env,
  fallback = path.join(__dirname, "webview"),
): string {
  if (config.server.web_dir !== undefined) {
    return path.isAbsolute(config.server.web_dir)
      ? config.server.web_dir
      : path.resolve(configBaseDir, config.server.web_dir);
  }
  return env.YOKE_WEB_DIR ?? env.AGENT_TEAM_WEB_DIR ?? fallback;
}

export function resolveIceOptions(
  config: Pick<AppConfig, "rtc">,
  env: NodeJS.ProcessEnv = process.env,
): IceOptions {
  return {
    YOKE_STUN: config.rtc?.stun ?? env.YOKE_STUN ?? env.AGENT_TEAM_STUN,
    TURN_KEY_ID: config.rtc?.turn_key_id ?? env.TURN_KEY_ID,
    TURN_KEY_API_TOKEN: config.rtc?.turn_key_api_token ?? env.TURN_KEY_API_TOKEN,
    TURN_URLS: config.rtc?.turn_urls ?? env.TURN_URLS,
    TURN_SECRET: config.rtc?.turn_secret ?? env.TURN_SECRET,
  };
}

type Runtime = { close(): void };
export function run(
  start: (
    config: ReturnType<typeof loadConfig>,
    ice: IceOptions,
  ) => Runtime | undefined | Promise<Runtime | undefined>,
) {
  const iceEnv = {
    YOKE_STUN: process.env.YOKE_STUN ?? process.env.AGENT_TEAM_STUN,
    TURN_KEY_ID: process.env.TURN_KEY_ID,
    TURN_KEY_API_TOKEN: process.env.TURN_KEY_API_TOKEN,
    TURN_URLS: process.env.TURN_URLS,
    TURN_SECRET: process.env.TURN_SECRET,
  };
  delete process.env.TURN_KEY_API_TOKEN;
  delete process.env.TURN_SECRET;
  const release = acquireInstance(baseDir);
  let unbind: (() => void) | undefined;
  const unlock = () => {
    unbind?.();
    release();
  };
  process.once("exit", unlock);
  let config: AppConfig;
  try {
    const current = resolveStorage({ config: configPath });
    if (current.raw !== undefined && isSetupPending(current.raw))
      throw Error(
        "Complete setup in Yoke Desktop or configure a center or node before starting Yoke",
      );
    if (path.relative(baseDir, current.dataDir))
      throw Error("Storage location changed during startup. Please restart Yoke.");
    unbind = bindStorage({ dataDir: baseDir, configPath });
    config = loadConfig(baseDir);
  } catch (error) {
    process.removeListener("exit", unlock);
    unlock();
    throw error;
  }
  port = resolveServerPort(config);
  webDir = resolveServerWebDir(config, configDir);
  let runtime: Runtime | undefined;
  async function boot() {
    runtime = await start(config, config.serverEnabled ? resolveIceOptions(config, iceEnv) : {});
  }
  void boot();
  function shutdown() {
    runtime?.close();
    process.exit(0);
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);

  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception, saving state before exit:", err);
    runtime?.close();
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection, saving state before exit:", reason);
    runtime?.close();
    process.exit(1);
  });
}
