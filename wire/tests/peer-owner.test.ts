import { expect, it } from "vitest";
import { browserOwner, peerOwner, sameOwner } from "../src/transport/peer-owner";
import { rtcResponse } from "../src/protocol/transfer";
import { peerLoss, lostReply } from "../src/transport/signal";

it("keeps link and channel loss distinct in signaling and transfer receipts", () => {
  for (const [receipt, code] of [
    [{ op: "lost" }, "link_lost"],
    [{ op: "lost", scope: "channel" }, "channel_lost"],
  ] as const) {
    expect(rtcResponse.parse(receipt)).toEqual(receipt);
    expect(peerLoss(lostReply.parse(receipt)).code).toBe(code);
  }
  expect(rtcResponse.safeParse({ op: "lost", scope: "unknown" }).success).toBe(false);
});

it("binds peers by both principal kind and id across JSON boundaries", () => {
  const id = "a".repeat(64);
  const browser = browserOwner.parse({ kind: "browser", id });
  const device = peerOwner.parse({ kind: "device", id });
  expect(sameOwner(browser, peerOwner.parse(JSON.parse(JSON.stringify(browser))))).toBe(true);
  expect(sameOwner(browser, device)).toBe(false);
  expect(browserOwner.safeParse(device).success).toBe(false);
  for (const owner of [
    id,
    { kind: "unknown", id },
    { kind: "browser", id: "malformed" },
    { ...device, additional: 1 },
  ])
    expect(peerOwner.safeParse(owner).success).toBe(false);
});
