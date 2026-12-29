import { expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowMetadataSearch } from "../../src/metadata-search";
import { DeviceSearch } from "../../../server/core/search/device";

it("searches only the selected device directories and retries just the missing device", async () => {
  const base = mkdtempSync(join(tmpdir(), "arteam-search-"));
  const session = new AbortController();
  try {
    const machines = ["desk", "laptop"].map((device, i) => {
      const root = join(base, device, "Downloads");
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "book.pdf"), Buffer.alloc(21 + i));
      writeFileSync(join(root, "other.txt"), "unrelated");
      writeFileSync(join(base, device, "private-book.pdf"), "outside");
      const grant = new AbortController();
      const connection = new AbortController();
      const local = allowMetadataSearch(join(base, device, "config.toml"), root, grant.signal);
      return {
        device,
        grant: grant.signal,
        connection: connection.signal,
        search: vi.fn((_attempt: number, signal: AbortSignal) => local({ name: "book" }, signal)),
      };
    });
    let online = false;
    const acquire = vi.fn((device: string) =>
      machines.find((m) => m.device === device && (online || device === "desk")),
    );
    const batch = new DeviceSearch(["desk", "laptop"], session.signal, acquire);
    await Promise.all([batch.start(), batch.start()]);
    expect(batch.snapshot()).toMatchObject([
      {
        device: "desk",
        attempt: 1,
        status: "done",
        result: { partial: false, files: [{ path: "book.pdf", size: 21 }] },
      },
      { device: "laptop", attempt: 1, status: "offline" },
    ]);
    expect(batch.snapshot()[1]).not.toHaveProperty("result");
    online = true;
    await Promise.all(["desk", "laptop", "unknown", "laptop"].map((device) => batch.retry(device)));
    expect(acquire.mock.calls).toEqual([["desk"], ["laptop"], ["laptop"]]);
    expect(batch.snapshot()).toMatchObject([
      { device: "desk", attempt: 1, status: "done", result: { files: [{ size: 21 }] } },
      {
        device: "laptop",
        attempt: 2,
        status: "done",
        result: { files: [{ path: "book.pdf", size: 22 }] },
      },
    ]);
    for (const machine of machines) expect(machine.search).toHaveBeenCalledTimes(1);
  } finally {
    session.abort();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["cancel", "disconnect", "revoke"])(
  "does not wait for an abandoned child or accept its late result after %s",
  async (reason) => {
    const session = new AbortController();
    let grant = new AbortController(),
      connection = new AbortController();
    let late!: (result: string) => void;
    const pending = new Promise<string>((resolve) => {
      late = resolve;
    });
    const search = vi.fn((attempt: number, _signal: AbortSignal) =>
      attempt === 1 ? pending : Promise.resolve("new"),
    );
    const batch = new DeviceSearch(["desk"], session.signal, (device) => ({
      device,
      grant: grant.signal,
      connection: connection.signal,
      search,
    }));
    const started = batch.start();
    expect(batch.snapshot()).toEqual([{ device: "desk", attempt: 1, status: "running" }]);
    if (reason === "revoke") grant.abort();
    else if (reason === "disconnect") connection.abort();
    else batch.cancel("desk");
    await started;
    expect(search.mock.calls[0][1].aborted).toBe(true);
    expect(batch.snapshot()[0].status).toBe(reason === "disconnect" ? "offline" : "cancelled");
    if (reason === "revoke") {
      await batch.retry("desk");
      expect(search).toHaveBeenCalledTimes(1);
      expect(batch.snapshot()[0].status).toBe("cancelled");
    }
    connection = new AbortController();
    grant = new AbortController();
    await batch.retry("desk");
    late("old");
    await pending;
    expect(batch.snapshot()).toEqual([
      { device: "desk", attempt: reason === "revoke" ? 3 : 2, status: "done", result: "new" },
    ]);
    expect(search).toHaveBeenCalledTimes(2);
  },
);

it("reports cancelled attempts if the parent was already closed and waits for all children on a repeated start", async () => {
  const closed = new AbortController();
  closed.abort();
  const acquire = vi.fn();
  const stopped = new DeviceSearch(["desk"], closed.signal, acquire);
  await stopped.start();
  expect(stopped.snapshot()).toEqual([{ device: "desk", attempt: 1, status: "cancelled" }]);
  expect(acquire).not.toHaveBeenCalled();

  const session = new AbortController();
  const live = new DeviceSearch(["desk"], session.signal, (device) => ({
    device,
    grant: session.signal,
    connection: session.signal,
    search: () => new Promise<string>(() => {}),
  }));
  const first = live.start();
  const done = vi.fn();
  const second = live.start().then(done);
  await Promise.resolve();
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  session.abort();
  await Promise.all([first, second]);
  expect(done).toHaveBeenCalledOnce();
});

it("stops dispatch and retries when the parent loses its center", async () => {
  const session = new AbortController();
  const search = vi.fn(() => {
    session.abort();
    return Promise.resolve("stale");
  });
  const acquire = vi.fn((device: string) => ({
    device,
    grant: new AbortController().signal,
    connection: new AbortController().signal,
    search,
  }));
  const batch = new DeviceSearch(["one", "two"], session.signal, acquire);
  await batch.start();
  await batch.retry("two");
  expect(acquire.mock.calls).toEqual([["one"]]);
  expect(batch.snapshot().map((s) => s.status)).toEqual(["cancelled", "cancelled"]);
});

it("rejects ambiguous device IDs, misrouted endpoints and local errors without leaking content", async () => {
  const signal = new AbortController().signal;
  const search = vi.fn(() => Promise.reject(Error("private path")));
  const acquire = (device: string) => ({
    device: device === "a" ? "b" : device,
    grant: signal,
    connection: signal,
    search,
  });
  expect(() => new DeviceSearch(["a", "a"], signal, acquire)).toThrow();
  const batch = new DeviceSearch(["a", "b"], signal, acquire);
  await batch.start();
  expect(search).toHaveBeenCalledTimes(1);
  expect(batch.snapshot()).toEqual([
    { device: "a", attempt: 1, status: "failed" },
    { device: "b", attempt: 1, status: "failed" },
  ]);
});
