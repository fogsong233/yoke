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
  const lost = new Error("WebRTC connection lost");
  expect(recoverRoute(lost, true, true)).toBe(STOP);
  expect(recoverRoute(lost, true)).toBe(CENTER);
  expect(recoverRoute(lost, false)).toBe(REOPEN);
});
