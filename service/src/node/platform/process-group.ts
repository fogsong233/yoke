import { spawn, type ChildProcess } from "child_process";
import * as windows from "./windows";
import * as posix from "./posix";
const platform = process.platform === "win32" ? windows : posix;
export const { signalGroup, processGroups } = platform;
export class ProcessGroup {
  private gone = false;
  private pid?: number;
  constructor(private child: ChildProcess) {
    platform.bind(
      child,
      (pid) => {
        this.pid = pid;
      },
      () => !this.gone,
    );
  }

  alive(): boolean {
    if (this.gone || !this.child.pid) return false;
    if (this.child.exitCode === null && this.child.signalCode === null) return true;
    if (this.pid) {
      try {
        signalGroup(this.pid, 0);
        return true;
      } catch {
        // The group's last process exited.
      }
    }
    this.gone = true;
    return false;
  }

  kill(signal: "SIGTERM" | "SIGKILL"): void {
    if (!this.alive()) return;
    if (!this.pid) {
      this.gone = true;
      this.child.kill();
      return;
    }
    try {
      signalGroup(this.pid, signal);
    } catch {
      // Gone meanwhile.
    }
  }
}

export type BashOptions = { cwd?: string; env?: NodeJS.ProcessEnv } & (
  { stdout: "ignore"; stderr: "pipe" } | { log: number }
);
export function spawnBash(args: string[], options: BashOptions) {
  const child = platform.launch(args, options);
  return { child, group: new ProcessGroup(child) };
}
export function spawnEditor(cli: string, args: string[], env: NodeJS.ProcessEnv) {
  return process.platform === "win32"
    ? spawnBash([cli, ...args], { env, stdout: "ignore", stderr: "pipe" })
    : {
        child: spawn(cli, args, { env, detached: true, stdio: ["ignore", "ignore", "pipe"] }),
        group: undefined,
      };
}
