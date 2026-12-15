import { run, baseDir, port, webDir } from "../runtime";
import { LocalCenter } from "./local/center";

run((config, ice) => {
  if (!config.serverEnabled || config.node.enabled)
    throw Error("start:server requires server.enabled=true and node.enabled=false in config.toml");
  return new LocalCenter(port, baseDir, webDir, undefined, ice);
});
