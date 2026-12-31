import { describe, expect, it, vi } from "vitest";
import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import { sessionEnvironment } from "yoke-wire/environment";
import { backendForModel } from "yoke-wire/presets";
import type { RemoteDevice } from "yoke-wire/protocol/device";
import {
  PROBE_RPC_TIMEOUT_MS,
  SYNC_RPC_TIMEOUT_MS,
  probeRemoteSession,
  requestProbe,
  requestSync,
  syncRemoteFingerprint,
} from "../core/usage/panel";

function makeHost(
  request: (method: string, payload: unknown, timeoutMs?: number) => Promise<unknown>,
  notify: RemoteDevice["channel"]["notify"],
): RemoteDevice {
  return {
    connected: true,
    settings: { accounts: [], defaultAccount: null, projects: {}, quota: [] },
    channel: { notify },
    commands: [],
    request: <T>(method: string, payload: unknown, timeoutMs?: number) =>
      request(method, payload, timeoutMs) as Promise<T>,
  };
}

describe("probeRemoteSession, syncRemoteFingerprint and request helpers", () => {
  it("passes PROBE_RPC_TIMEOUT_MS (180s) and count/strict to host.request", async () => {
    const request = vi.fn().mockResolvedValue({ status: "busy" });
    const notify = vi.fn<RemoteDevice["channel"]["notify"]>();
    const host = makeHost(request, notify);
    const outcome = await probeRemoteSession(
      host,
      "agent-1",
      "gpt-6.2-astra",
      "run-1",
      new AbortController().signal,
      { count: 3, strict: true, backend: "codex", effort: "high", fast: false },
    );
    expect(outcome).toEqual({ status: "busy" });
    expect(PROBE_RPC_TIMEOUT_MS).toBe(180_000);
    expect(request).toHaveBeenCalledWith(
      "fingerprint_rpc",
      {
        type: "fingerprint_run",
        id: "agent-1",
        model: "gpt-6.2-astra",
        runId: "run-1",
        count: 3,
        strict: true,
        backend: "codex",
        effort: "high",
        fast: false,
      },
      PROBE_RPC_TIMEOUT_MS,
    );
  });

  it("passes SYNC_RPC_TIMEOUT_MS (120s) to host.request and handles synced/timeout/offline", async () => {
    const request = vi.fn().mockResolvedValue({
      status: "synced",
      builtAt: "2026-12-30T05:56:00.421Z",
      modelCount: 90,
      updated: true,
      source: "https://lm.ikale.io/data/",
    });
    const notify = vi.fn<RemoteDevice["channel"]["notify"]>();
    const host = makeHost(request, notify);
    const outcome = await syncRemoteFingerprint(host, true, "sync-1", new AbortController().signal);
    expect(SYNC_RPC_TIMEOUT_MS).toBe(120_000);
    expect(outcome).toEqual({
      status: "synced",
      builtAt: "2026-12-30T05:56:00.421Z",
      modelCount: 90,
      updated: true,
      source: "https://lm.ikale.io/data/",
    });
    expect(request).toHaveBeenCalledWith(
      "fingerprint_rpc",
      { type: "fingerprint_sync", runId: "sync-1", force: true },
      SYNC_RPC_TIMEOUT_MS,
    );

    const cancel = vi.fn();
    expect(
      await requestSync(
        () => Promise.reject(new DeviceUnavailable(504)),
        cancel,
        new AbortController().signal,
      ),
    ).toEqual({ status: "timeout" });
    expect(cancel).toHaveBeenCalledTimes(1);

    expect(
      await requestSync(
        () => Promise.reject(new DeviceUnavailable(503)),
        cancel,
        new AbortController().signal,
      ),
    ).toEqual({ status: "offline" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("maps DeviceUnavailable(504) to timeout and cancels the remote probe", async () => {
    const cancel = vi.fn();
    const outcome = await requestProbe(
      () => Promise.reject(new DeviceUnavailable(504)),
      cancel,
      new AbortController().signal,
    );
    expect(outcome).toEqual({ status: "timeout" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("maps DeviceUnavailable(503) to offline and non-channel errors to failed", async () => {
    const cancel = vi.fn();
    expect(
      await requestProbe(
        () => Promise.reject(new DeviceUnavailable(503)),
        cancel,
        new AbortController().signal,
      ),
    ).toEqual({ status: "offline" });
    expect(cancel).not.toHaveBeenCalled();

    expect(
      await requestProbe(
        () => Promise.resolve({ status: "completed", report: {} }),
        cancel,
        new AbortController().signal,
      ),
    ).toEqual({ status: "failed" });
    expect(cancel).not.toHaveBeenCalled();
  });

  it("does not leak CLAUDE_CODE_OAUTH_TOKEN into ACP probe environments and resolves legacy backend", () => {
    const env = sessionEnvironment(
      {
        accounts: { work: { oauth_token: "secret-oauth" } },
        cursor: null,
        providers: {},
      },
      "work",
      "myacp/sonnet",
      "work",
      "acp",
    );
    expect(env).toBeUndefined();
    expect(backendForModel("gpt-6.2-astra")).toBe("codex");
    expect(backendForModel("claude-opus-5-5")).toBe("claude");
  });
});
