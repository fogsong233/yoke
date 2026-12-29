import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { TransferFailure, PeerFailure, readFailure } from "agent-team-wire/protocol/failure";
import { RAW_TOO_LARGE } from "agent-team-wire/protocol/files";
import { readPeerFailure } from "agent-team-wire/transport/route";
import { recoverRoute } from "agent-team-wire/transfer/routing";
import { STOP, CENTER } from "agent-team-wire/kernel/bindings";
import { transferError, handleTransfer } from "../core/transfer/http";
import { BrowserPeers } from "../core/transport/browser-peers";

const cases = JSON.parse(
  readFileSync(new URL("../../wire/tests/device-failures.json", import.meta.url), "utf8"),
) as Record<string, number>;

it.each(Object.entries(cases))(
  "maps device code %s to HTTP %i regardless of its label",
  async (code, status) => {
    for (const error of ["Transfer access revoked", "Transfer access revoked.", "Translated"]) {
      const result = await handleTransfer(
        new URL("https://test/api/transfer?ws=a"),
        Buffer.from(JSON.stringify({ op: "open", path: "book.pdf" })),
        () => () => Promise.reject(readFailure(code, error)),
      );
      expect(result).toEqual({ status, body: { code, error } });
      const received = readPeerFailure(result.status, result.body);
      const retry = ["link_lost", "channel_lost", "relay_unavailable", "capacity"].includes(code);
      expect(recoverRoute(received, true)).toBe(retry ? CENTER : STOP);
    }
  },
);

it("rejects text-only and unknown error codes without granting a new route or leaking paths", () => {
  for (const code of [undefined, "constructor", "__proto__", "unknown"]) {
    const error = readFailure(code, "Unknown or expired transfer");
    expect(transferError(error)).toMatchObject({ status: 502, body: { code: "failed" } });
    expect(transferError(error).body.error).not.toContain(error.message);
    expect(recoverRoute(error, true)).toBe(STOP);
  }
});

it("requires a matching HTTP status before a device failure can change routes", () => {
  const retryable = ["link_lost", "channel_lost", "relay_unavailable", "capacity"];
  const statuses = new Set([401, 504, ...Object.values(cases)]);
  for (const status of statuses) {
    for (const code of retryable) {
      const failure = readPeerFailure(status, { code, error: "Translated" });
      if (status === 410) expect(failure).toMatchObject({ code: "expired" });
      if (status === 401 || status === 403) expect(failure).toMatchObject({ code: "denied" });
      expect(recoverRoute(failure, true)).toBe(cases[code] === status ? CENTER : STOP);
    }
  }
  expect(readPeerFailure(410, null)).toMatchObject({ code: "expired" });
});

it("uses the shared raw size code and ignores the same words from untyped failures", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TransferFailure("raw_too_large", "Large"))
    .mockRejectedValueOnce(Error(RAW_TOO_LARGE))
    .mockRejectedValueOnce(new PeerFailure("denied", RAW_TOO_LARGE));
  const peers = new BrowserPeers(
    () => undefined,
    () => true,
    () => ({ read, endpoint: vi.fn() }),
  );
  const url = new URL("https://test/api/file/raw?device=host&share=root&path=book.pdf");
  url.searchParams.set("version", crypto.randomUUID());
  const preview = () => peers.preview(url, { id: "user", allowed: () => true });
  expect(await preview()).toEqual({ status: 413, body: { code: "raw_too_large", error: "Large" } });
  for (let i = 0; i < 2; i++)
    expect(await preview()).toMatchObject({ status: 403, body: { code: "denied" } });
});
