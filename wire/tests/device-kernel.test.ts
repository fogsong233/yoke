import { LinkLost, readPeerFailure } from "../src/transport/route";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { kernel } from "../src/kernel/runtime";
import type { DeviceKernel } from "../src/kernel/bindings";
import { windowEnd, readEnd, writeEnd, resumeOffset, validAck } from "../src/transfer/core";
import { recoverRoute } from "../src/transfer/routing";
import { STOP, CENTER, REOPEN } from "../src/kernel/bindings";

const cases = JSON.parse(
  readFileSync(new URL("../rust/vectors.json", import.meta.url), "utf8"),
) as [ScalarRule, number[], number][];

type ScalarRule = Exclude<keyof DeviceKernel, `step${string}` | "memory" | "scratch">;

it.each(cases)("shares the Android JNI fixture %s(%j) → %i", (name, args, result) => {
  const run: (...args: number[]) => number = kernel()[name];
  expect(run(...args)).toBe(result);
});

it("does not narrow invalid numbers to a valid transfer cursor", () => {
  for (const bad of [2 ** 32, 0.5, NaN, Infinity, -1]) {
    expect(() => windowEnd(10, bad)).toThrow();
    expect(writeEnd(10, 0, bad, 1)).toBe(-1);
    expect(readEnd(10, 0, 1, bad, 10, "tag")).toBe(-1);
    expect(resumeOffset(10, bad, 4, 4)).toBe(-1);
    expect(validAck(0, { offset: bad, data: new Uint8Array() })).toBe(false);
  }
});

it("never switches routes on permission or integrity failures, or for peer-only documents", () => {
  for (const error of [
    "Transfer access revoked",
    "Transfer checksum mismatch",
    "Invalid peer receipt",
  ])
    expect(recoverRoute(new Error(error), true)).toBe(STOP);
  expect(recoverRoute(Error("WebRTC connection lost"), true)).toBe(STOP);
  const lost = new LinkLost();
  expect(recoverRoute(lost, true, true)).toBe(STOP);
  expect(recoverRoute(lost, true)).toBe(CENTER);
  expect(recoverRoute(lost, false)).toBe(REOPEN);
});

it("uses the failure code across localized, reordered and conflicting HTTP responses", () => {
  const transient = { error: "Access revoked", code: "link_lost" };
  expect(recoverRoute(readPeerFailure(502, transient), true)).toBe(CENTER);
  expect(recoverRoute(readPeerFailure(403, transient), true)).toBe(STOP);
  expect(recoverRoute(readPeerFailure(502, { error: "WebRTC connection lost" }), true)).toBe(STOP);
});

it.each([502, 503, 504])("recovers only a missing HTTP %i error body", (status) => {
  const failure = readPeerFailure(status, null);
  expect(recoverRoute(failure, true)).toBe(CENTER);
  expect(recoverRoute(failure, false)).toBe(REOPEN);
  expect(recoverRoute(failure, true, true)).toBe(STOP);
  for (const body of [{}, { error: "link_lost" }, { code: "unknown" }, { code: "checksum" }])
    expect(recoverRoute(readPeerFailure(status, body), true)).toBe(STOP);
});

it("does not retry other statuses when no error body is available", () => {
  for (const status of [400, 401, 403, 409, 410, 429, 500, 501, 505])
    expect(recoverRoute(readPeerFailure(status, null), true)).toBe(STOP);
});
