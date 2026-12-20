import { spawn } from "child_process";
import { spawnBash } from "yoke/src/compat/platform";
export {
  ProcessGroup,
  processGroups,
  signalGroup,
  spawnBash,
  type BashOptions,
} from "yoke/src/compat/platform";

export function spawnEditor(cli: string, args: string[], env: NodeJS.ProcessEnv) {
  return process.platform === "win32"
    ? spawnBash([cli, ...args], { env, stdout: "ignore", stderr: "pipe" })
    : {
        child: spawn(cli, args, { env, detached: true, stdio: ["ignore", "ignore", "pipe"] }),
        group: undefined,
      };
}
