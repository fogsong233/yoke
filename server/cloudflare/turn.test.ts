import assert from "node:assert/strict";
import { test } from "node:test";
import { startLocalWorker } from "./test-worker";

void test("the deployed compatibility flags allow TURN credential requests without redirects", async (t) => {
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  const worker = await startLocalWorker("server/cloudflare/turn.test-worker.ts", {
    config: "server/cloudflare/wrangler.jsonc",
    ip: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    local: true,
    persist: false,
    logLevel: "error",
    envFiles: [],
    experimental: {
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      watch: false,
      showInteractiveDevSession: false,
    },
  });
  t.after(() => worker.stop());
  const response = await fetch("http://127.0.0.1:" + worker.port, { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [
    { urls: ["turn:relay.invalid:3478"], username: "test", credential: "ttl" },
  ]);
});
