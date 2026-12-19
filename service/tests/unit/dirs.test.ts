import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { completeDirs, resolveWorkspacePath } from "../../src/node/repo/dirs";
import { fromMsysPath } from "../../src/node/platform/paths";

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "dirs-test-"));
  for (const d of ["alpha", "alps", "beta", ".hidden"]) {
    fs.mkdirSync(path.join(root, d));
  }
  fs.writeFileSync(path.join(root, "alpine.txt"), "not a dir");
  fs.mkdirSync(path.join(root, "alpha", "nested"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

it("recognizes MSYS drive paths only on Windows and leaves UNC paths intact", () => {
  const win = process.platform === "win32";
  for (const input of ["/d/agent-team", "\\d\\agent-team"]) {
    expect(fromMsysPath(input)).toBe(win ? "D:\\agent-team" : input);
  }
  expect(fromMsysPath("/d/")).toBe(win ? "D:\\" : "/d/");
  for (const input of ["D:\\agent-team", "\\\\d\\share", "//d/share", "/data/repo"]) {
    expect(fromMsysPath(input)).toBe(input);
  }
});

describe("completeDirs", () => {
  it("lists all visible directories for a trailing-slash prefix", () => {
    const dirs = completeDirs(root + "/");
    expect(dirs).toEqual([
      path.join(root, "alpha") + path.sep,
      path.join(root, "alps") + path.sep,
      path.join(root, "beta") + path.sep,
    ]);
  });

  it("filters by partial name and excludes files", () => {
    const dirs = completeDirs(path.join(root, "alp"));
    // "alpine.txt" is a file and must not appear even though it matches.
    expect(dirs).toEqual([path.join(root, "alpha") + path.sep, path.join(root, "alps") + path.sep]);
  });

  it("shows hidden directories only when the partial starts with a dot", () => {
    expect(completeDirs(root + "/")).not.toContain(path.join(root, ".hidden") + path.sep);
    expect(completeDirs(path.join(root, ".hi"))).toEqual([path.join(root, ".hidden") + path.sep]);
  });

  it("descends into subdirectories", () => {
    expect(completeDirs(path.join(root, "alpha") + path.sep)).toEqual([
      path.join(root, "alpha", "nested") + path.sep,
    ]);
  });

  it("returns [] for nonexistent parents and relative paths", () => {
    expect(completeDirs("/definitely/not/a/real/path/x")).toEqual([]);
    expect(completeDirs("relative/path")).toEqual([]);
  });

  it("expands ~ to the home directory", () => {
    const dirs = completeDirs("~/");
    expect(completeDirs("~" + path.sep)).toEqual(dirs);
    expect(completeDirs("~")).toEqual(dirs);
    expect(dirs.every((d) => d.startsWith(os.homedir() + path.sep))).toBe(true);
  });
});

describe("resolveWorkspacePath", () => {
  it("accepts existing directories and normalizes the path", () => {
    expect(resolveWorkspacePath(root + "/alpha/")).toBe(path.join(root, "alpha"));
    expect(resolveWorkspacePath(`${root}/alpha/../beta`)).toBe(path.join(root, "beta"));
  });

  it("rejects files, missing paths, relative paths, and empty input", () => {
    expect(resolveWorkspacePath(path.join(root, "alpine.txt"))).toBeNull();
    expect(resolveWorkspacePath(path.join(root, "nope"))).toBeNull();
    expect(resolveWorkspacePath("relative")).toBeNull();
    expect(resolveWorkspacePath("  ")).toBeNull();
  });

  it("expands ~", () => {
    expect(resolveWorkspacePath("~")).toBe(os.homedir());
  });

  it("creates only the last project directory, under an existing unlinked parent", () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(root, ".create-")));
    const create = { root: parent, createIfMissing: true };
    const leaf = path.join(parent, "new project");
    expect(resolveWorkspacePath("new project", { root: parent })).toBeNull();
    expect(fs.existsSync(leaf)).toBe(false);
    expect(resolveWorkspacePath("new project/", create)).toBe(leaf);
    expect(fs.statSync(leaf).isDirectory()).toBe(true);
    expect(resolveWorkspacePath(leaf, create)).toBe(leaf);
    const link = path.join(parent, "linked");
    fs.symlinkSync(path.join(root, "beta"), link, "junction");
    for (const invalid of [
      "../outside",
      "new project/../escape",
      "missing/child",
      "newline\n",
      "linked/escape",
      path.join(root, "alpine.txt"),
    ]) {
      expect(resolveWorkspacePath(invalid, create)).toBeNull();
    }
    expect(fs.existsSync(path.join(root, "beta", "escape"))).toBe(false);
    expect(fs.existsSync(path.join(parent, "missing"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "alpine.txt"), "utf8")).toBe("not a dir");
  });
});
