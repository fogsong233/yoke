import { run, baseDir } from "../runtime";
import { ExecutionNode } from "./execution";

run((config) => {
  if (config.serverEnabled || !config.node.enabled)
    throw Error("start:node requires server.enabled=false and node.enabled=true in config.toml");
  return new ExecutionNode(baseDir);
});
