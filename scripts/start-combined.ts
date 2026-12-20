import { run, baseDir, port, webDir } from "../server/local/runtime";

run(async (config, ice) => {
  if (config.serverEnabled) {
    const { Server } = await import("./local-center");
    return new Server(port, baseDir, webDir, ice);
  }
  if (config.node.enabled) {
    const { ExecutionNode } = await import("./device-runtime");
    return new ExecutionNode(baseDir);
  }
});
