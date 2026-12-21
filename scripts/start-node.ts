import { existsSync, watchFile } from "node:fs";
import { join, resolve } from "node:path";
import { run, baseDir } from "../server/local/runtime";
import { ExecutionNode } from "./device-runtime";

const owner = /^--yoke-node-owner=([a-f0-9]{32})$/.exec(process.argv[2] ?? "")?.[1];
if (owner && resolve(baseDir, "config.toml") !== process.argv[3])
  throw Error("Yoke node manager config path does not match AGENT_TEAM_BASE_DIR");

run((config) => {
  if (config.serverEnabled || !config.node.enabled)
    throw Error("start:node requires server.enabled=false and node.enabled=true in config.toml");
  return new ExecutionNode(baseDir);
});

if (owner) {
  const stop = join(baseDir, ".agent-team", "yoke-node", "stop-" + owner);
  const shutdown = () => process.emit("SIGTERM", "SIGTERM");
  watchFile(stop, { persistent: false, interval: 250 }, (stat) => {
    if (stat.isFile()) shutdown();
  });
  if (existsSync(stop)) setImmediate(shutdown);
}
