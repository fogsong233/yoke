import { spawn, type ChildProcess } from "child_process";
import type { BashOptions } from "./process-group";
import * as fs from "fs";
// The process groups agy leads, oldest first: each command it runs is
// `bash -c <command>` (or what bash execed in its place), a child of agy
// leading a group of its own on a terminal (agy/background). The panel MCP
// bridge agy spawns is left out. Linux: read from /proc.
export function processGroups(agyPid: number): Array<{ pid: number; argv: string[] }> {
  const found: Array<{ pid: number; start: number; argv: string[] }> = [];
  let entries: string[];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8");
      // The fields after the command name, which may hold spaces itself:
      // state, ppid, pgrp, … starttime (the 22nd field).
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const pid = Number(entry);
      if (Number(fields[1]) !== agyPid || Number(fields[2]) !== pid) continue;
      const argv = fs.readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0");
      if (argv.some((a) => a.includes("agent-team-mcp-"))) continue;
      found.push({ pid, start: Number(fields[19]), argv });
    } catch {
      // gone meanwhile
    }
  }
  return found
    .sort((a, b) => a.start - b.start || a.pid - b.pid)
    .map(({ pid, argv }) => ({ pid, argv }));
}

export function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL" | 0): void {
  process.kill(-pid, signal);
}

export function launch(args: string[], options: BashOptions): ChildProcess {
  const log = "log" in options ? options.log : undefined;
  return spawn("bash", args, {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["ignore", log ?? "ignore", log ?? "pipe"],
  });
}
export function bind(child: ChildProcess, started: (id: number) => void) {
  if (child.pid) started(child.pid);
}
