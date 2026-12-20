import { spawn } from "child_process";
import { afterEach, expect, it, vi } from "vitest";
import { spawnAppServer } from "../src/drivers/codex/app-server";

vi.mock("child_process", async (original) => {
  const stop = () => {
    throw new Error("intercepted");
  };
  return {
    ...(await original<typeof import("child_process")>()),
    spawn: vi.fn(stop),
    execFile: vi.fn(stop),
    execFileSync: vi.fn(stop),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("launches the background Codex transport without a console and keeps its pipes", () => {
  vi.stubEnv("AGENT_TEAM_CODEX_BIN", process.execPath);
  vi.stubEnv("VITEST", undefined);
  expect(() => spawnAppServer({ cwd: process.cwd() })).toThrow("intercepted");
  expect(spawn).toHaveBeenCalledWith(
    process.execPath,
    ["app-server"],
    expect.objectContaining({ windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }),
  );
});
