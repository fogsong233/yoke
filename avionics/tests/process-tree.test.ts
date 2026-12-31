import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";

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
