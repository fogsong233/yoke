import assert from "node:assert/strict";
import { test } from "node:test";
import { onFetchPort } from "./test-worker";

void test("releases a Fetch-blocked dynamic port before starting another worker and propagates unrelated errors", async () => {
  let stopped = false;
  const failure = Error("fixture failed to start");
  await assert.rejects(
    onFetchPort(() => {
      if (stopped) return Promise.reject(failure);
      return Promise.resolve({
        port: 6000,
        stop: () => {
          stopped = true;
          return Promise.resolve();
        },
      });
    }),
    (error) => error === failure,
  );
  assert.equal(stopped, true);
});
