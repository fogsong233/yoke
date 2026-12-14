import { execFileSync, spawn, type ChildProcess } from "child_process";
import { createInterface } from "readline";

const windows = process.platform === "win32";

export function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL" | 0): void {
  if (windows)
    execFileSync("kill.exe", ["-" + signal, "--", "-" + pid], {
      windowsHide: true,
      stdio: "ignore",
    });
  else process.kill(-pid, signal);
}

export class ProcessGroup {
  private gone = false;
  private pid?: number;
  constructor(private child: ChildProcess) {
    if (!windows) {
      this.pid = child.pid;
      return;
    }
    const lines = createInterface({ input: child.stdout! });
    child.stdin!.on("error", () => {});
    lines.once("line", (line) => {
      lines.close();
      const pid = Number(line);
      if (this.gone || !Number.isSafeInteger(pid) || pid <= 1) {
        child.stdin!.end();
        return;
      }
      this.pid = pid;
      child.stdin!.end("ready\n");
    });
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

// MSYS assigns its own process group id. Do not start the command until
// Node has it: even an immediate abort must leave no untracked children.
export function spawnBash(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } & (
    { stdout: "ignore"; stderr: "pipe" } | { log: number }
  ),
) {
  const { cwd, env } = options;
  const log = "log" in options ? options.log : undefined;
  const redirect = log === undefined ? ">/dev/null" : ">&2";
  const script = `echo $$; read -r ack || exit 1; exec </dev/null ${redirect}; exec bash "$@"`;
  const child: ChildProcess = spawn("bash", windows ? ["-c", script, "bash", ...args] : args, {
    cwd,
    env,
    windowsHide: true,
    detached: !windows,
    stdio: [windows ? "pipe" : "ignore", windows ? "pipe" : (log ?? "ignore"), log ?? "pipe"],
  });
  return { child, group: new ProcessGroup(child) };
}
