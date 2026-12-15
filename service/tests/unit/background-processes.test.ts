import { execFile, execFileSync, spawn } from "child_process";
import { afterEach, expect, it, vi } from "vitest";
import { findBySuffix } from "../../src/project/paths";
import { changes } from "../../src/node/repo/diff";
import { gitStatus, repositoryRoot } from "../../src/node/repo/git";
import { spawnAppServer } from "../../src/node/session/codex-rpc";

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

const hidden: unknown = expect.objectContaining({ windowsHide: true });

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

it("hides console windows for repository discovery and polling", async () => {
  repositoryRoot(".");
  await expect(gitStatus(".")).rejects.toThrow("intercepted");
  expect(execFileSync).toHaveBeenCalledWith("git", expect.any(Array), hidden);
  expect(execFile).toHaveBeenCalledWith("git", expect.any(Array), hidden, expect.any(Function));
});

it("hides Git windows when opening Changes", async () => {
  await expect(changes(".")).rejects.toThrow("intercepted");
  expect(execFile).toHaveBeenCalledWith("git", expect.any(Array), hidden, expect.any(Function));
});

it("hides the Git window when resolving a project file by name", async () => {
  await findBySuffix("file.ts", ".", undefined);
  expect(execFile).toHaveBeenCalledWith("git", expect.any(Array), hidden, expect.any(Function));
});
