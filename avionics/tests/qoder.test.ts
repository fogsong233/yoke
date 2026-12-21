import { beforeEach, expect, it, vi } from "vitest";
import { startDaemon } from "@qodercn-ai/qodercn-agent-sdk";
import { QoderSession } from "../src/drivers/qoder/session";

vi.mock("@qodercn-ai/qodercn-agent-sdk", () => ({
  startDaemon: vi.fn(),
  qodercliAuth: () => ({}),
}));

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
const fake = (state: Daemon["state"], stop: Daemon["stop"]) =>
  ({ state, stop }) as unknown as Daemon;

beforeEach(() => vi.mocked(startDaemon).mockReset());

it("replaces a daemon that failed after it was ready and reports a failed replacement", async () => {
  const stopped = vi.fn(() => Promise.resolve());
  const first = fake("ready", stopped) as { state: Daemon["state"] } & Daemon;
  const second = fake("failed", stopped);
  vi.mocked(startDaemon).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const session = new QoderSession({ cwd: process.cwd() });
  session.setLaunch({ executable: process.execPath, proxy: false });
  await expect(session.ready()).resolves.toBeUndefined();
  first.state = "failed";
  await expect(session.ready()).rejects.toThrow("Qoder daemon is not ready");
  expect(startDaemon).toHaveBeenCalledTimes(2);
  expect(stopped).toHaveBeenCalledTimes(2);
});

it("does not start a replacement daemon after a close races retirement", async () => {
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stop = vi.fn(() => waiting);
  const first = fake("ready", stop) as { state: Daemon["state"] } & Daemon;
  vi.mocked(startDaemon).mockResolvedValueOnce(first);
  const session = new QoderSession({ cwd: process.cwd() });
  session.setLaunch({ executable: process.execPath, proxy: false });
  await session.ready();
  first.state = "failed";
  const reconnect = session.ready();
  const rejected = expect(reconnect).rejects.toThrow("Qoder startup was stopped");
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  await session.stopped();
  finish();
  await rejected;
  expect(startDaemon).toHaveBeenCalledOnce();
});

it("waits for an idle daemon to stop before opening another", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let finish!: () => void;
  const exiting = new Promise<void>((resolve) => (finish = resolve));
  const stop = vi.fn(() => exiting);
  vi.mocked(startDaemon)
    .mockResolvedValueOnce(fake("ready", stop))
    .mockResolvedValueOnce(fake("ready", () => Promise.resolve()));
  const session = new QoderSession({ cwd: process.cwd() });
  session.setLaunch({ executable: process.execPath, proxy: false });
  session.setIdleReapMs(1000);
  try {
    await session.ready();
    await vi.advanceTimersByTimeAsync(1000);
    expect(stop).toHaveBeenCalledOnce();
    const ready = session.ready();
    expect(startDaemon).toHaveBeenCalledOnce();
    finish();
    await ready;
    expect(startDaemon).toHaveBeenCalledTimes(2);
  } finally {
    finish();
    await session.stopped();
    vi.useRealTimers();
  }
});
