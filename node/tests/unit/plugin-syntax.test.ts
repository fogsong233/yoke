import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadSnapshot } from "../../src/plugins/snapshot";

vi.mock("node:child_process", { spy: true });

it("reuses only successful Windows syntax checks and rechecks secrets every time", () => {
  const root = mkdtempSync(join(tmpdir(), "plugin-syntax-"));
  const check = (body: string) =>
    loadSnapshot(
      { projectId: "test", root },
      { "plugin.toml": 'id = "test"\nversion = "1"', "scripts/test.mjs": body },
      ["PLUGIN_SYNTAX_TEST"],
    );
  const valid = 'export default "public-fixture"';
  try {
    vi.stubEnv("PLUGIN_SYNTAX_TEST", undefined);
    vi.mocked(spawnSync).mockClear();
    expect(check(valid)).toEqual(check(valid));
    const runs = process.platform === "win32" ? 1 : 2;
    expect(spawnSync).toHaveBeenCalledTimes(runs);
    vi.stubEnv("PLUGIN_SYNTAX_TEST", "public-fixture");
    expect(() => check(valid)).toThrow("environment secret");
    expect(spawnSync).toHaveBeenCalledTimes(runs);
    expect(() => check("export (")).toThrow("Invalid JavaScript");
    expect(() => check("export (")).toThrow("Invalid JavaScript");
    expect(spawnSync).toHaveBeenCalledTimes(runs + 2);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
