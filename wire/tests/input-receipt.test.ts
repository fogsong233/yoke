import { expect, it } from "vitest";
import { readInputReceipt } from "../src/protocol/input-receipt";
import {
  humanInput,
  sanitizeSurfaceHumanInput,
  surfaceInputReceipt,
} from "../src/protocol/surface";

it("decodes the same input receipts on the lightweight browser channel and at the center", () => {
  const valid = {
    type: "surface_input_receipt",
    hostId: "desktop",
    surfaceId: "primary",
    leaseId: "lease",
    inputSeq: 1,
    status: "applied",
  };
  for (const patch of [
    {},
    { status: "failed" },
    { status: "reset" },
    { status: "stale" },
    { status: "unknown" },
    { inputSeq: 0 },
    { inputSeq: 1.1 },
    { inputSeq: 0x7fffffff },
    { inputSeq: 0x80000000 },
    { leaseId: "" },
    { hostId: "two words" },
    { surfaceId: "a".repeat(257) },
    { extra: true },
  ]) {
    const packet = { ...valid, ...patch };
    const parsed = surfaceInputReceipt.safeParse(packet);
    expect(readInputReceipt(packet)).toEqual(parsed.success ? parsed.data : undefined);
  }
});

it("validates live down and up pointer events while rejecting partial coordinates", () => {
  const size = { width: 1920, height: 1080 };
  expect(
    sanitizeSurfaceHumanInput(
      { type: "down", x: 10, y: 20, button: "right", modifiers: ["Control", "Control"] },
      size,
    ),
  ).toEqual({ type: "down", x: 10, y: 20, button: "right", modifiers: ["Control"] });
  expect(sanitizeSurfaceHumanInput({ type: "up" }, size)).toEqual({ type: "up" });
  expect(sanitizeSurfaceHumanInput({ type: "up", x: 30, y: 40, button: "left" }, size)).toEqual({
    type: "up",
    x: 30,
    y: 40,
    button: "left",
  });
  expect(humanInput.safeParse({ type: "up", x: 30 }).success).toBe(false);
  expect(humanInput.safeParse({ type: "up", y: 40 }).success).toBe(false);
  expect(() => sanitizeSurfaceHumanInput({ type: "up", x: 1920, y: 10 }, size)).toThrow();
});
