import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";
import { ProcessGroup } from "../src/platform/process-group";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it.runIf(process.platform === "win32")(
  "stops the helpers of a harness it closes by force on Windows",
  async () => {
    const transport = spawnJsonRpc(process.execPath, [
      join(__dirname, "fixtures", "process-tree.mjs"),
    ]);
    const helper = await new Promise<number>((resolve) => {
      transport.onMessage((message) => {
        const pid = (message.params as { pid?: unknown } | undefined)?.pid;
        if (message.method === "helper" && typeof pid === "number") resolve(pid);
      });
    });
    try {
      expect(alive(helper)).toBe(true);
      transport.close();
      await transport.exited;
      await vi.waitFor(() => expect(alive(helper)).toBe(false), { timeout: 10_000 });
    } finally {
      if (alive(helper)) process.kill(helper);
    }
  },
  20_000,
);

it.runIf(process.platform === "win32")(
  "closes Windows handshake stdin before hard-killing a pre-PID process group",
  () => {
    vi.useFakeTimers();
    try {
      const makeChild = () => {
        const emitter = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const kill = vi.fn(() => true);
        let written = "";
        stdin.on("data", (chunk: Buffer) => {
          written += chunk.toString("utf8");
        });
        const child = Object.assign(emitter, {
          pid: 4242,
          exitCode: null as number | null,
          signalCode: null as NodeJS.Signals | null,
          stdin,
          stdout,
          kill,
        });
        return { child, stdin, stdout, kill, written: () => written };
      };

      const clean = makeChild();
      const cleanGroup = new ProcessGroup(clean.child as unknown as ChildProcess);
      cleanGroup.kill("SIGTERM");
      expect(clean.stdin.writableEnded).toBe(true);
      expect(clean.kill).not.toHaveBeenCalled();

      // A late PID line after SIGTERM must not release the command with "ready\n".
      clean.stdout.write("999\n");
      expect(clean.written()).toBe("");

      // Immediate SIGKILL waits for the grace window; exiting cleanly cancels TerminateProcess.
      cleanGroup.kill("SIGKILL");
      expect(clean.kill).not.toHaveBeenCalled();
      clean.child.exitCode = 1;
      clean.child.emit("exit", 1, null);
      vi.advanceTimersByTime(1_000);
      expect(clean.kill).not.toHaveBeenCalled();
      expect(cleanGroup.alive()).toBe(false);

      // If the wrapper stays stuck past the grace window, SIGKILL falls back to child.kill().
      const stuck = makeChild();
      const stuckGroup = new ProcessGroup(stuck.child as unknown as ChildProcess);
      stuckGroup.kill("SIGTERM");
      stuckGroup.kill("SIGKILL");
      vi.advanceTimersByTime(499);
      expect(stuck.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(stuck.kill).toHaveBeenCalledTimes(1);
      expect(stuckGroup.alive()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  },
);
