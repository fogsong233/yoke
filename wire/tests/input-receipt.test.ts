import { expect, it } from "vitest";
import { readInputReceipt } from "../src/protocol/input-receipt";
import { surfaceInputReceipt } from "../src/protocol/surface";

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
