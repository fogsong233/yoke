import * as path from "path";
import { loadConfig } from "./config/config";

const port = parseInt(process.env.AGENT_TEAM_PORT ?? "9800", 10);
const baseDir = process.env.AGENT_TEAM_BASE_DIR ?? process.cwd();
const webDir = process.env.AGENT_TEAM_WEB_DIR ?? path.join(__dirname, "webview");

const config = loadConfig(baseDir);
let runtime: { close(): void } | undefined;
async function start() {
  if (config.serverEnabled) {
    const { Server } = await import("./server/local/server");
    runtime = new Server(port, baseDir, webDir);
  } else if (config.node.enabled) {
    const { ExecutionNode } = await import("./node/execution");
    runtime = new ExecutionNode(baseDir);
  }
}
void start();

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
