import { run, baseDir, port, webDir } from "./runtime";

run(async (config, ice) => {
  if (config.serverEnabled) {
    const { Server } = await import("./server/local/server");
    return new Server(port, baseDir, webDir, ice);
  }
  if (config.node.enabled) {
    const { ExecutionNode } = await import("./node/execution");
    return new ExecutionNode(baseDir);
  }
});
