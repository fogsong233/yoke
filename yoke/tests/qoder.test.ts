import { expect, it, vi } from "vitest";
import { startDaemon } from "@qodercn-ai/qodercn-agent-sdk";
import { QoderSession } from "../src/drivers/qoder";

vi.mock("@qodercn-ai/qodercn-agent-sdk", () => ({
  startDaemon: vi.fn(),
  qodercliAuth: () => ({}),
}));

it("replaces a daemon that failed after it was ready and reports a failed replacement", async () => {
  const stopped = vi.fn(() => Promise.resolve());
  type Daemon = Awaited<ReturnType<typeof startDaemon>>;
  const fake = (state: Daemon["state"]) => ({ state, stop: stopped });
  const first = fake("ready");
  const second = fake("failed");
  vi.mocked(startDaemon)
    .mockResolvedValueOnce(first as unknown as Daemon)
    .mockResolvedValueOnce(second as unknown as Daemon);
  const session = new QoderSession({ cwd: process.cwd() });
  session.setLaunch({ executable: process.execPath, proxy: false });
  await expect(session.ready()).resolves.toBeUndefined();
  first.state = "failed";
  await expect(session.ready()).rejects.toThrow("Qoder daemon is not ready");
  expect(startDaemon).toHaveBeenCalledTimes(2);
  expect(stopped).toHaveBeenCalledTimes(2);
});
