import type { IceOptions } from "agent-team-wire/transport/ice";
import * as path from "path";
import { loadConfig } from "./config/config";

export const port = parseInt(process.env.AGENT_TEAM_PORT ?? "9800", 10);
export const baseDir = process.env.AGENT_TEAM_BASE_DIR ?? process.cwd();
export const webDir = process.env.AGENT_TEAM_WEB_DIR ?? path.join(__dirname, "webview");

type Runtime = { close(): void };
export function run(
  start: (
    config: ReturnType<typeof loadConfig>,
    ice: IceOptions,
  ) => Runtime | undefined | Promise<Runtime | undefined>,
) {
  const { AGENT_TEAM_STUN, TURN_KEY_ID, TURN_KEY_API_TOKEN, TURN_URLS, TURN_SECRET } = process.env;
  delete process.env.TURN_KEY_API_TOKEN;
  delete process.env.TURN_SECRET;
  const config = loadConfig(baseDir);
  let runtime: Runtime | undefined;
  async function boot() {
    runtime = await start(
      config,
      config.serverEnabled
        ? { AGENT_TEAM_STUN, TURN_KEY_ID, TURN_KEY_API_TOKEN, TURN_URLS, TURN_SECRET }
        : {},
    );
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
