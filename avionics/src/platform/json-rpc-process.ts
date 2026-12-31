import { spawn, execFile } from "child_process";
import { Socket } from "node:net";
import { win32 } from "node:path";
import { createInterface } from "node:readline";

import type { RpcMessage, Transport } from "../transport/json-rpc";

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  versioned?: boolean;
  label?: string;
  onStderr?: (chunk: string) => void;
}

const taskkill = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");

// Harness children (shells, MCP servers, helpers) would otherwise outlive a forced stop.
function killWindowsTree(pid: number, fallback: () => void): void {
  execFile(taskkill, ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => {
    if (error) fallback();
  });
}

export function spawnJsonRpc(
  command: string,
  args: readonly string[],
  options: ProcessOptions = {},
): Transport & { readonly exited: Promise<void> } {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    throw new Error("Use an executable or Node.js with its script entrypoint for Windows stdio");
  }
  const script = process.platform === "win32" && /\.[cm]?js$/i.test(command);
  const child = spawn(script ? process.execPath : command, script ? [command, ...args] : args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const listeners = new Set<(message: RpcMessage) => void>();
  const closers = new Set<(reason: string) => void>();
  let reason: string | undefined;
  let stderr = "";
  let stopping = false;
  const end = (message: string) => {
    if (reason !== undefined) return;
    reason = message;
    for (const listener of closers) listener(reason);
    closers.clear();
    listeners.clear();
  };
  const readStderr = (chunk: string) => {
    stderr = (stderr + chunk).slice(-2_000);
    options.onStderr?.(chunk);
  };
  child.stderr.setEncoding("utf8").on("data", readStderr);
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on("error", (error: Error) => end(error.message));
  }
  lines.on("error", (error) => end(error.message));
  lines.on("line", (line) => {
    let msg: RpcMessage;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed;
    } catch {
      return;
    }
    for (const listener of listeners) listener(msg);
  });
  child.on("error", (error) => end(error.message));
  let finishExit!: () => void;
  const exited = new Promise<void>((resolve) => {
    finishExit = resolve;
  });
  let finished = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (finished) return;
    finished = true;
    lines.close();
    child.stderr.off("data", readStderr);
    // Descendants that inherited a pipe can keep writing after the harness exits.
    for (const stream of [child.stdout, child.stderr]) {
      stream.resume();
      if (stream instanceof Socket) stream.unref();
    }
    const tail = stderr.trim().split("\n").at(-1);
    end(`${options.label ?? command} exited (${code ?? signal})${tail ? `: ${tail}` : ""}`);
    finishExit();
  };
  child.once("close", finish);
  child.once("exit", (code, signal) => {
    if (stopping) finish(code, signal);
    else {
      const timer = setTimeout(finish, 250, code, signal);
      timer.unref();
      void exited.then(() => clearTimeout(timer));
    }
  });
  return {
    get pid() {
      return child.pid;
    },
    exited,
    write(message) {
      if (reason !== undefined || stopping) return;
      child.stdin.write(
        JSON.stringify(options.versioned ? { jsonrpc: "2.0", ...message } : message) + "\n",
      );
    },
    onMessage: (listener) => listeners.add(listener),
    onClose(listener) {
      if (reason === undefined) closers.add(listener);
      else listener(reason);
    },
    close(graceful = false) {
      if (stopping) return;
      stopping = true;
      child.stdin.end();
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(child.exitCode, child.signalCode);
        return;
      }
      if (child.pid === undefined) return;
      const pid = child.pid;
      // EOF lets an idle harness flush its session and stop its own helpers.
      // On Windows TerminateProcess stops only the harness, so a forced stop takes its tree.
      const kill = (signal: "SIGTERM" | "SIGKILL") => {
        if (process.platform === "win32") killWindowsTree(pid, () => child.kill(signal));
        else child.kill(signal);
      };
      if (!graceful) kill("SIGTERM");
      const timer = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        kill("SIGKILL");
      }, 5_000);
      timer.unref();
      void exited.then(() => clearTimeout(timer));
    },
  };
}
