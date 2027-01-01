import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedPathsSince, gateReportSchema, selectChecks, summarizeSteps } from "./gate.mjs";

const ids = (paths, options = {}) =>
  selectChecks(paths, { platform: "linux", ...options }).map(({ id }) => id);

test("selects checks by path and runs their build prerequisites first", () => {
  assert.deepEqual(ids(["docs/testing.md", "README.md"]), ["check"]);
  assert.deepEqual(ids(["frontend/android/app/src/main/AndroidManifest.xml"]), [
    "check",
    "kernel",
    "wire",
  ]);
  assert.deepEqual(ids([String.raw`frontend\webview\src\layout\Canvas.tsx`]), [
    "check",
    "webview",
    "build",
    "build-node",
    "build-server",
    "studio",
    "smoke-builds",
    "cloudflare",
  ]);
  assert.deepEqual(
    ids(["node/desktop-native/media/src/lib.rs"], { platform: "win32", requested: ["L2"] }),
    [
      "check",
      "build",
      "build-node",
      "build-server",
      "desktop-media-package",
      "stage-desktop",
      "desktop-native",
      "desktop-browser-media",
      "installer",
      "smoke-builds",
      "windows-node-manager",
    ],
  );
  assert.ok(ids(["scripts/desktop/install-gstreamer-linux.sh"]).includes("desktop-media-package"));
});

test("limits test layers, preserves Tauri staging and uses the full host gate for unknown paths", () => {
  assert.deepEqual(ids(["docs/testing.md"], { all: true, requested: ["L0"] }), ["check", "kernel"]);
  assert.deepEqual(ids(["frontend/desktop/src-tauri/src/main.rs"], { requested: ["L1"] }), [
    "check",
    "desktop",
    "build-node",
    "build-server",
    "stage-desktop",
    "tauri",
  ]);
  assert.deepEqual(ids(["wire/rust/scenarios.json"]), ids([], { all: true }));
  assert.deepEqual(ids(["package-lock.json"]), ids([], { all: true }));
  assert.ok(!ids([], { all: true }).includes("windows-node-manager"));
  assert.ok(!ids([], { all: true, platform: "win32" }).includes("cloudflare"));
});

test("covers workspace tests that directly consume cross-package changes", () => {
  assert.ok(ids(["node/src/desktop/driver.ts"]).includes("desktop"));
  assert.ok(ids(["node/src/plugins/runtime.ts"]).includes("cloudflare"));
  assert.ok(ids(["server/local/config/config.ts"]).includes("desktop"));
  assert.ok(ids(["server/core/surface/sessions.ts"]).includes("webview"));
});

test("includes both sides of a rename and keeps an existing output file out of the scope", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "yoke gate scope "));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const output = join(cwd, "gate report.json");
  git("init", "--quiet");
  writeFileSync(join(cwd, "old contract.json"), "{}");
  git("add", "old contract.json");
  git(
    "-c",
    "user.name=Gate Test",
    "-c",
    "user.email=gate@example.test",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  const base = git("rev-parse", "HEAD");
  renameSync(join(cwd, "old contract.json"), join(cwd, "new contract.json"));
  git("add", "--all");
  writeFileSync(join(cwd, "extra fixture.json"), "[]");
  const expected = ["extra fixture.json", "new contract.json", "old contract.json"];
  assert.deepEqual(changedPathsSince(cwd, base, output), expected);
  writeFileSync(output, "{}");
  assert.deepEqual(changedPathsSince(cwd, base, output), expected);
});

const step = {
  id: "studio",
  layer: "L2",
  command: ["node", "--test", "frontend/webview/tests/web-ui-browser.mjs"],
  attempt: 1,
  status: "passed",
  exitCode: 0,
  signal: null,
  durationMs: 140,
  passedCount: 2,
  leakDetected: null,
  error: null,
};

test("validates a versioned JSON report and rejects missing or mistyped results", () => {
  const steps = [step];
  const report = {
    schemaVersion: 1,
    baseCommit: "a".repeat(40),
    headCommit: "b".repeat(40),
    platform: { os: "linux", arch: "x64", node: "v26.14.0" },
    startedAt: "2026-12-31T00:00:00.000Z",
    scope: "all",
    changedPaths: [],
    layers: ["L2"],
    repeat: 1,
    steps,
    ...summarizeSteps(steps),
  };
  assert.deepEqual(gateReportSchema.parse(JSON.parse(JSON.stringify(report))), report);
  for (const bad of [
    { ...report, schemaVersion: 2 },
    { ...report, baseCommit: "main" },
    { ...report, passed: "true" },
    { ...report, steps: [{ ...step, exitCode: undefined }] },
    { ...report, steps: [{ ...step, durationMs: -1 }] },
  ]) {
    assert.equal(gateReportSchema.safeParse(bad).success, false);
  }
});

test("retains the first failure across repetitions and distinguishes unchecked leaks", () => {
  const failure = { ...step, exitCode: 1, status: "failed" };
  const blocked = { ...step, exitCode: null, status: "blocked" };
  assert.deepEqual(summarizeSteps([failure, { ...step, attempt: 2 }, blocked]), {
    leakDetected: null,
    repetitionFailed: true,
    passed: false,
  });
  assert.deepEqual(summarizeSteps([failure, blocked]), {
    leakDetected: null,
    repetitionFailed: false,
    passed: false,
  });
  assert.deepEqual(summarizeSteps([step, { ...failure, attempt: 2, leakDetected: true }]), {
    leakDetected: true,
    repetitionFailed: true,
    passed: false,
  });
  assert.deepEqual(summarizeSteps([{ ...step, leakDetected: false }, step]), {
    leakDetected: false,
    repetitionFailed: false,
    passed: true,
  });
});
