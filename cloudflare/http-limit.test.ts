import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request as WorkerRequest } from "@cloudflare/workers-types";
import { limitedBody } from "./http";

void test("rejects oversize transfers after a bounded drain, without admitting the tail", async () => {
  function make(length: number, declared?: number) {
    let reads = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (reads === length) controller.close();
          else controller.enqueue(new Uint8Array([++reads]));
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("http://localhost/api/transfer", {
      method: "POST",
      headers: declared === undefined ? {} : { "Content-Length": String(declared) },
      body,
      duplex: "half",
    }) as unknown as WorkerRequest;
    return { request, read: () => reads, wasCancelled: () => cancelled };
  }
  const exact = make(3, 3);
  assert.deepEqual(await limitedBody(exact.request, 3, 2), Buffer.from([1, 2, 3]));
  const smallOverrun = make(5, 5);
  assert.equal(await limitedBody(smallOverrun.request, 3, 2), undefined);
  assert.equal(smallOverrun.read(), 5);
  assert.equal(smallOverrun.wasCancelled(), false);
  const unbounded = make(100);
  assert.equal(await limitedBody(unbounded.request, 3, 2), undefined);
  assert.equal(unbounded.read(), 6);
  assert.equal(unbounded.wasCancelled(), true);
  const declared = make(100, 100);
  assert.equal(await limitedBody(declared.request, 3, 2), undefined);
  assert.equal(declared.read(), 0);
  const ordinary = make(5, 5);
  assert.equal(await limitedBody(ordinary.request, 3), undefined);
  assert.equal(ordinary.read(), 0);
});
