import { spawn, type ChildProcess, execFile, execFileSync } from "child_process";
import type { BashOptions } from "./process-group";
import { promisify } from "util";
import { createInterface } from "readline";
function msysLeaders() {
  const leaders = new Map<number, number>();
  const table = execFileSync("ps.exe", ["-l"], { windowsHide: true, encoding: "utf8" });
  for (const row of table.split("\n")) {
    const [pid, , group, winpid] = row.trim().split(/\s+/).map(Number);
    if (pid > 1 && pid === group) leaders.set(winpid, pid);
  }
  return leaders;
}

function matchLeader(leaders: Map<number, number>, bash: number, children: number[]) {
  const candidates = children.filter((id) => leaders.has(id));
  return leaders.get(bash) ?? (candidates.length === 1 ? leaders.get(candidates[0]) : undefined);
}

// MSYS processes launched by a native program have PPID 1 in MSYS.
// Match Windows children to MSYS group leaders by WINPID. On exec, the
// original bash.exe waits for the new Windows process, its direct child.
export async function processGroups(agyPid: number) {
  // Snapshot MSYS leaders before WMI so an exec between WMI and ps cannot hide the leader,
  // and refresh lazily if a newly spawned bash registered after the first snapshot.
  const before = msysLeaders();
  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$all=@(([wmisearcher]'SELECT ProcessId,ParentProcessId,Name,CreationDate FROM Win32_Process').Get())
    $all | Where-Object { $_.ParentProcessId -eq ${agyPid} -and $_.Name -eq 'bash.exe' } |
      Sort-Object CreationDate,ProcessId | ForEach-Object {
        $id = $_.ProcessId
        $children = ($all | Where-Object { $_.ParentProcessId -eq $id }).ProcessId
        "$id $children"
      }`,
    ],
    { windowsHide: true, timeout: 15_000 },
  );
  let after: Map<number, number> | undefined;
  const groups: Array<{ pid: number; argv: string[] }> = [];
  for (const line of stdout.trim().split("\n")) {
    const [bash, ...children] = line.trim().split(/\s+/).map(Number);
    if (!bash) continue;
    let pid = matchLeader(before, bash, children);
    if (!pid) {
      after ??= msysLeaders();
      pid = matchLeader(after, bash, children);
    }
    if (!pid) continue;
    try {
      const argv = execFileSync("cat.exe", [`/proc/${pid}/cmdline`], {
        windowsHide: true,
        encoding: "utf8",
      }).split("\0");
      groups.push({ pid, argv });
    } catch {
      // Gone meanwhile.
    }
  }
  return groups;
}

export function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL" | 0): void {
  execFileSync("kill.exe", ["-" + signal, "--", "-" + pid], {
    windowsHide: true,
    stdio: "ignore",
  });
}

// MSYS assigns its own process group id. Do not start the command until
// Node has it: even an immediate abort must leave no untracked children.
export function launch(args: string[], options: BashOptions) {
  const { cwd, env } = options;
  const log = "log" in options ? options.log : undefined;
  const redirect = log === undefined ? ">/dev/null" : ">&2";
  const script = `echo $$; read -r ack || exit 1; exec </dev/null ${redirect}; exec bash "$@"`;
  const child: ChildProcess = spawn("bash", ["-c", script, "bash", ...args], {
    cwd,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", log ?? "pipe"],
  });
  return child;
}
export function bind(child: ChildProcess, started: (id: number) => void, alive: () => boolean) {
  const lines = createInterface({ input: child.stdout! });
  child.stdin!.on("error", () => {});
  lines.once("line", (line) => {
    lines.close();
    const pid = Number(line);
    if (!alive() || !Number.isSafeInteger(pid) || pid <= 1) {
      child.stdin!.end();
      return;
    }
    started(pid);
    child.stdin!.end("ready\n");
  });
}
