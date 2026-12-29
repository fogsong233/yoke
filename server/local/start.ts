import { run, baseDir, configDir, resolveServerPort, resolveServerWebDir } from "./runtime";
import { LocalCenter } from "./center";

run((config, ice) => {
  if (!config.serverEnabled || config.node.enabled)
    throw Error("start:server requires server.enabled=true and node.enabled=false in config.toml");
  return new LocalCenter(
    resolveServerPort(config),
    baseDir,
    resolveServerWebDir(config, configDir),
    undefined,
    ice,
  );
});
