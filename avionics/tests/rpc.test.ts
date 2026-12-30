import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { JsonRpcClient } from "../src/transport/json-rpc";
import { spawnJsonRpc } from "../src/platform/json-rpc-process";

it("reads final JSON-RPC output without waiting for an independent child holding the same pipe", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "avionics-pipe-test-"));
  const marker = join(cwd, "child-completed");
  const fake = `
    const { spawn } = require("node:child_process");
    const { createInterface } = require("node:readline");
    const input = createInterface({ input: process.stdin });
    input.once("line", () => {
      const child = spawn(process.execPath, [
        "-e", "setTimeout(()=>process.stdout.write('independent output',()=>require('node:fs').writeFileSync(process.argv[1],'alive')),800)", process.argv[1],
      ], {
        // The independent writer must not hold the test directory open on Windows.
        cwd: require("node:os").tmpdir(),
        detached: true, stdio: ["ignore", 1, 2], windowsHide: true,
      });
      child.unref();
      process.stdout.write('{"jsonrpc":"2.0","id":1,"result":"last frame"}\\n', () => process.exit(0));
    });
  `;
  const processTransport = spawnJsonRpc(process.execPath, ["-e", fake, marker], {
    cwd,
    versioned: true,
  });
  const rpc = new JsonRpcClient(processTransport);
  try {
    const tail = rpc.request("read", {});
    const unfinished = rpc.request("unanswered", {});
    const rejected = expect(unfinished).rejects.toThrow("exited");
    expect(await tail).toBe("last frame");
    await rejected;
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await vi.waitFor(async () => expect(await readFile(marker, "utf8")).toBe("alive"), {
      timeout: 2_000,
    });
  } finally {
    rpc.close();
    await processTransport.exited;
    await rm(cwd, { recursive: true, force: true });
  }
});
