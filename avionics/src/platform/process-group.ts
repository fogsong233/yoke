import type { ChildProcess } from "child_process";
import * as windows from "./windows";
import * as posix from "./posix";
const platform = process.platform === "win32" ? windows : posix;
export const { signalGroup, processGroups } = platform;
const PRE_PID_FORCE_KILL_MS = 500;

export class ProcessGroup {
  private gone = false;
  private stoppedAt?: number;
  private forceKill?: ReturnType<typeof setTimeout>;
  private pid?: number;
  constructor(private child: ChildProcess) {
    platform.bind(
      child,
      (pid) => {
        this.pid = pid;
      },
      () => !this.gone && this.stoppedAt === undefined,
    );
    const clearForceKill = () => {
      if (this.forceKill) {
        clearTimeout(this.forceKill);
        this.forceKill = undefined;
      }
    };
    child.once("exit", clearForceKill);
    child.once("close", clearForceKill);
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
      // On Windows, launch() gates `exec bash "$@"` behind `read -r ack || exit 1`.
      // Closing stdin ends the wrapper cleanly instead of calling TerminateProcess
      // while msys-2.0.dll is still initializing.
      if (this.child.stdin) {
        if (this.stoppedAt === undefined) {
          this.stoppedAt = Date.now();
          if (!this.child.stdin.writableEnded) this.child.stdin.end();
        }
        if (signal === "SIGKILL") {
          const remaining = PRE_PID_FORCE_KILL_MS - (Date.now() - this.stoppedAt);
          if (remaining <= 0) {
            this.forceTerminatePrePid();
          } else if (!this.forceKill) {
            this.forceKill = setTimeout(() => this.forceTerminatePrePid(), remaining);
            this.forceKill.unref();
          }
        }
        return;
      }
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

  private forceTerminatePrePid(): void {
    if (this.forceKill) {
      clearTimeout(this.forceKill);
      this.forceKill = undefined;
    }
    if (!this.alive() || this.pid) return;
    this.gone = true;
    this.child.kill();
  }
}

export type BashOptions = { cwd?: string; env?: NodeJS.ProcessEnv } & (
  { stdout: "ignore"; stderr: "pipe" } | { log: number }
);
export function spawnBash(args: string[], options: BashOptions) {
  const child = platform.launch(args, options);
  return { child, group: new ProcessGroup(child) };
}
