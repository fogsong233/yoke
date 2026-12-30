import { statePath } from "../server/local/config/storage";
import { existsSync, watchFile } from "node:fs";
import { resolve } from "node:path";
import { run, baseDir, configPath } from "../server/local/runtime";
import { ExecutionNode } from "./device-runtime";

const owner = /^--yoke-node-owner=([a-f0-9]{32})$/.exec(process.argv[2] ?? "")?.[1];
if (owner && resolve(configPath) !== process.argv[3])
  throw Error("Yoke node manager configuration path mismatch");

run((config) => {
  if (config.serverEnabled || !config.node.enabled)
    throw Error("start:node requires server.enabled=false and node.enabled=true in config.toml");
  return new ExecutionNode(baseDir);
});

if (owner) {
  const stop = statePath(baseDir, "yoke-node", "stop-" + owner);
  const shutdown = () => process.emit("SIGTERM", "SIGTERM");
  watchFile(stop, { persistent: false, interval: 250 }, (stat) => {
    if (stat.isFile()) shutdown();
  });
  if (existsSync(stop)) setImmediate(shutdown);
}
