import { execFile, execFileSync } from "child_process";
import { afterEach, expect, it, vi } from "vitest";
import { findBySuffix } from "../../../server/local/project/paths";
import { changes } from "../../../server/local/repo/diff";
import { gitStatus, repositoryRoot } from "../../../server/local/repo/git";

vi.mock("child_process", async (original) => {
  const stop = () => {
    throw new Error("intercepted");
  };
  return {
    ...(await original<typeof import("child_process")>()),
    execFile: vi.fn(stop),
    execFileSync: vi.fn(stop),
  };
});

afterEach(() => {
  vi.clearAllMocks();
});

const hidden: unknown = expect.objectContaining({ windowsHide: true });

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
