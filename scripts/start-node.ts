import { run, baseDir } from "../server/local/runtime";
import { ExecutionNode } from "./device-runtime";

run((config) => {
  if (config.serverEnabled || !config.node.enabled)
    throw Error("start:node requires server.enabled=false and node.enabled=true in config.toml");
  return new ExecutionNode(baseDir);
});
