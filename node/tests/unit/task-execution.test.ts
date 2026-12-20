import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { taskConfig } from "agent-team-wire/protocol/task";
import { MODEL_OPTIONS } from "agent-team-wire/presets";
import { pythonPath } from "../../src/session/host";

it("allows any installed harness without trusting the caller's cwd", () => {
  for (const backend of ["claude", "codex", "cursor", "agy", "qoder"] as const) {
    const model = { ...MODEL_OPTIONS[0], id: "device-model", backend };
    expect(taskConfig(model.id, { cwd: "wrong" }, [model])).toMatchObject({
      cwd: "",
      backend,
      task: true,
    });
  }
});

it("preserves the inherited executable search path and finds an activated Python", () => {
  const root = mkdtempSync(join(tmpdir(), "task-python-"));
  try {
    const win = process.platform === "win32";
    const dir = join(root, win ? "Scripts" : "bin");
    mkdirSync(dir);
    writeFileSync(join(dir, win ? "python.exe" : "python3"), "");
    const key = win ? "Path" : "PATH";
    const path = pythonPath({ [key]: "keep", VIRTUAL_ENV: root })?.[key];
    expect(path?.split(delimiter).slice(0, 2)).toEqual(["keep", dir]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
