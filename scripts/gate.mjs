import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

if (Number(process.versions.node.split(".")[0]) < 26)
  throw new Error("Yoke gate requires Node.js 26+");

const root = fileURLToPath(new URL("..", import.meta.url));
const layers = ["L0", "L1", "L2"];
const layerSchema = z.enum(layers);
const commitSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const stepSchema = z.strictObject({
  id: z.string(),
  layer: layerSchema.nullable(),
  command: z.array(z.string()).min(1),
  attempt: z.int().positive(),
  status: z.enum(["passed", "failed", "blocked"]),
  exitCode: z.int().nullable(),
  signal: z.string().nullable(),
  durationMs: z.int().nonnegative(),
  passedCount: z.int().nonnegative().nullable(),
  leakDetected: z.boolean().nullable(),
  error: z.string().nullable(),
});

export const gateReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  baseCommit: commitSchema,
  headCommit: commitSchema,
  platform: z.strictObject({ os: z.string(), arch: z.string(), node: z.string() }),
  startedAt: z.iso.datetime(),
  scope: z.enum(["all", "changed"]),
  changedPaths: z.array(z.string()),
  layers: z.array(layerSchema).min(1),
  repeat: z.int().positive(),
  steps: z.array(stepSchema).min(1),
  leakDetected: z.boolean().nullable(),
  repetitionFailed: z.boolean(),
  passed: z.boolean(),
});

const node = (...args) => [process.execPath, ...args];
const npm = (...args) => node(process.env.npm_execpath, "run", ...args);
const npmCheck = (id, args, requires = []) => ({
  id,
  args,
  engine: "npm",
  requires,
});
const workspaceTests = (workspace) => ({
  id: workspace.split("/").at(-1),
  args: ["test", "-w", workspace],
  engine: "npm",
  layer: "L1",
  count: "vitest",
});
const nodeTests = (...files) => [
  "--import",
  "tsx",
  "--test",
  "--test-concurrency=1",
  "--test-reporter=tap",
  ...files,
];
const cargoTests = (id, layer, manifest, options = {}) => ({
  id,
  layer,
  args: ["test", "--locked", "--manifest-path", manifest, ...(options.flags ?? [])],
  engine: "cargo",
  count: "rust",
  platforms: options.platforms,
  requires: options.requires,
});
const desktopPlatforms = ["win32", "linux"];
const checks = [
  npmCheck("check", ["check"]),
  cargoTests("kernel", "L0", "wire/rust/Cargo.toml"),
  ...["wire", "node", "server", "frontend/webview", "avionics"].map(workspaceTests),
  {
    id: "gate-tests",
    layer: "L1",
    engine: "node",
    args: nodeTests("scripts/gate.test.mjs"),
    count: "tap",
  },
  {
    id: "desktop",
    layer: "L1",
    engine: "npm",
    args: ["test:desktop"],
    count: "vitest",
    platforms: desktopPlatforms,
  },
  npmCheck("build", ["build"]),
  npmCheck("build-node", ["build:node"]),
  npmCheck("build-server", ["build:server"]),
  {
    id: "desktop-media-package",
    layer: "L2",
    engine: "npm",
    args: ["build:desktop-native", "--", "--dev"],
    platforms: desktopPlatforms,
  },
  npmCheck("stage-desktop", ["build:desktop", "--", "--stage"], ["build-node", "build-server"]),
  cargoTests("tauri", "L1", "frontend/desktop/src-tauri/Cargo.toml", {
    platforms: desktopPlatforms,
    requires: ["stage-desktop"],
  }),
  cargoTests("desktop-native", "L2", "node/desktop-native/Cargo.toml", {
    flags: ["--workspace"],
    platforms: desktopPlatforms,
  }),
  {
    id: "desktop-browser-media",
    layer: "L2",
    engine: "node",
    args: nodeTests("scripts/desktop/stream.test.mjs"),
    count: "tap",
    requires: ["desktop-native"],
    platforms: desktopPlatforms,
  },
  {
    id: "installer",
    layer: "L2",
    engine: "node",
    args: nodeTests("scripts/installer/installer.test.mjs", "scripts/installer/runtime.test.mjs"),
    count: "tap",
    requires: ["stage-desktop"],
    platforms: desktopPlatforms,
  },
  {
    id: "studio",
    layer: "L2",
    engine: "node",
    args: nodeTests(
      "frontend/webview/tests/web-ui-browser.mjs",
      "frontend/webview/tests/sandbox-browser.mjs",
    ),
    count: "tap",
    requires: ["build"],
    platforms: desktopPlatforms,
  },
  {
    id: "smoke-builds",
    layer: "L2",
    engine: "npm",
    args: ["smoke:builds"],
    count: "journey",
    requires: ["build", "build-node", "build-server"],
    leakCheck: true,
  },
  {
    id: "windows-node-manager",
    layer: "L2",
    engine: "powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts\\test-yoke-node.ps1"],
    count: "journey",
    requires: ["build-node"],
    platforms: ["win32"],
  },
  {
    id: "cloudflare",
    layer: "L2",
    engine: "npm",
    args: ["cf:verify"],
    count: "tap",
    env: { WRANGLER_SEND_METRICS: "false" },
    platforms: ["linux"],
  },
];

const testScopes = [
  [/^frontend\/android\//, ["kernel", "wire"]],
  [
    /^avionics\//,
    [
      "avionics",
      "wire",
      "node",
      "server",
      "webview",
      "desktop",
      "smoke-builds",
      "studio",
      "cloudflare",
    ],
  ],
  [
    /^node\//,
    [
      "node",
      "server",
      "desktop",
      "smoke-builds",
      "installer",
      "windows-node-manager",
      "cloudflare",
    ],
  ],
  [
    /^node\/(desktop-native\/|src\/desktop\/)/,
    ["desktop-native", "desktop-browser-media", "desktop-media-package"],
  ],
  [
    /^server\//,
    ["server", "node", "webview", "desktop", "smoke-builds", "studio", "cloudflare", "installer"],
  ],
  [/^frontend\/webview\//, ["webview", "studio", "smoke-builds", "cloudflare"]],
  [/^(frontend\/desktop\/|scripts\/desktop\/)/, ["desktop", "tauri", "installer"]],
  [
    /^scripts\/(?:desktop\/(?:stream\.test|gstreamer|native|install-gstreamer|pe-imports)\.mjs|desktop\/install-gstreamer-linux\.sh|build-desktop-native\.mjs)$/,
    ["desktop-browser-media", "desktop-media-package"],
  ],
  [/^scripts\/installer\//, ["installer"]],
  [/^scripts\/gate(?:\.test)?\.mjs$/, ["gate-tests", "smoke-builds", "studio"]],
];

export function selectChecks(
  paths,
  { all = false, requested = layers, platform = process.platform } = {},
) {
  const affected = new Set();
  for (const path of paths) {
    const name = path.replaceAll("\\", "/");
    if (/^(?:docs\/|README\.md$|AGENTS\.md$)/.test(name)) continue;
    const matches = testScopes.filter(([pattern]) => pattern.test(name));
    if (!matches.length) {
      all = true;
      break;
    }
    for (const [, ids] of matches) for (const id of ids) affected.add(id);
  }

  const selected = new Set(["check"]);
  for (const { id, layer, platforms } of checks) {
    if (
      requested.includes(layer) &&
      (all || affected.has(id)) &&
      (!platforms || platforms.includes(platform))
    ) {
      selected.add(id);
    }
  }
  for (const { id, requires } of checks.toReversed()) {
    if (selected.has(id)) for (const prerequisite of requires ?? []) selected.add(prerequisite);
  }
  return checks.filter(({ id }) => selected.has(id));
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Git did not complete");
  return result.stdout;
}

export function changedPathsSince(cwd, baseCommit, output) {
  const tracked = git(cwd, "diff", "--name-only", "-z", "--no-renames", baseCommit, "--");
  const untracked = git(cwd, "ls-files", "--others", "--exclude-standard", "-z")
    .split("\0")
    .filter((path) => relative(resolve(cwd, path), output) !== "");
  return [...new Set([...tracked.split("\0"), ...untracked].filter(Boolean))].sort();
}

function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: "string" },
      all: { type: "boolean" },
      layer: { type: "string" },
      repeat: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const requested = values.layer === undefined ? layers : [...new Set(values.layer.split(","))];
  if (!requested.every((layer) => layers.includes(layer)))
    throw new Error("--layer expects L0,L1,L2");
  const repeat = Number(values.repeat ?? 1);
  if (!/^\d+$/.test(values.repeat ?? "1") || !Number.isSafeInteger(repeat) || repeat < 1)
    throw new Error("--repeat expects a positive integer");
  return { ...values, requested, repeat };
}

async function runCheck(check, attempt, results, failedPrerequisites) {
  const reportPath = join(results, `${check.id}-${attempt}.json`);
  const args =
    check.count === "vitest"
      ? [
          ...check.args,
          "--",
          "--reporter=dot",
          "--reporter=json",
          `--outputFile.json=${reportPath}`,
        ]
      : check.args;
  const command =
    check.engine === "npm"
      ? npm(...args)
      : check.engine === "node"
        ? node(...args)
        : [check.engine, ...args];
  const step = {
    id: check.id,
    layer: check.layer ?? null,
    command,
    attempt,
    status: "blocked",
    exitCode: null,
    signal: null,
    durationMs: 0,
    passedCount: null,
    leakDetected: null,
    error: null,
  };
  if (failedPrerequisites.length) {
    step.error = `Failed prerequisites: ${failedPrerequisites.join(", ")}`;
    console.error(`[gate] ${check.id} blocked. ${step.error}`);
    return step;
  }

  console.log(`[gate] ${check.id} (attempt ${attempt})`);
  const start = performance.now();
  const [file, ...argv] = command;
  const child = spawn(file, argv, {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
    env: {
      ...process.env,
      ...check.env,
      NO_COLOR: "1",
      CARGO_TERM_COLOR: "never",
      ...(check.leakCheck && { YOKE_BUILD_SMOKE_LEAK_REPORT: reportPath }),
    },
  });
  const closed = new Promise((done) => {
    child.once("error", (error) => {
      step.error = error.message;
    });
    child.once("close", (exitCode, signal) =>
      done({ exitCode: step.error ? null : exitCode, signal }),
    );
  });
  for await (const line of createInterface({ input: child.stdout })) {
    console.log(line);
    if (check.count === "tap") {
      const match = /^# pass (\d+)$/.exec(line);
      if (match) step.passedCount = Number(match[1]);
    } else if (check.count === "rust") {
      const match = /^test result: (?:ok|FAILED)\. (\d+) passed;/.exec(line);
      if (match) step.passedCount = (step.passedCount ?? 0) + Number(match[1]);
    }
  }
  Object.assign(step, await closed);
  step.durationMs = Math.round(performance.now() - start);
  try {
    if (check.count === "vitest") {
      const data = JSON.parse(await readFile(reportPath, "utf8"));
      step.passedCount = z.int().nonnegative().parse(data.numPassedTests);
    }
    if (check.leakCheck) {
      const data = JSON.parse(await readFile(reportPath, "utf8"));
      step.leakDetected = z.array(z.int().positive()).parse(data.leakedChildren).length > 0;
    }
  } catch (error) {
    if (step.exitCode === 0) step.error = error.message;
  }
  if (check.count === "journey") step.passedCount = Number(step.exitCode === 0);
  if (check.count && step.exitCode === 0 && step.passedCount === null)
    step.error ??= "The test runner did not report a pass count";
  step.status = step.exitCode === 0 && !step.error && !step.leakDetected ? "passed" : "failed";
  if (step.error) console.error(`[gate] ${check.id}: ${step.error}`);
  return step;
}

export function summarizeSteps(steps) {
  const repeated = new Set(steps.filter((step) => step.attempt > 1).map((step) => step.id));
  return {
    leakDetected: steps.some((step) => step.leakDetected === true)
      ? true
      : steps.some((step) => step.leakDetected === false)
        ? false
        : null,
    repetitionFailed: steps.some((step) => repeated.has(step.id) && step.status === "failed"),
    passed: steps.length > 0 && steps.every((step) => step.status === "passed"),
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    console.log(
      "npm run gate -- [--base <ref>] [--all] [--layer L0,L1,L2] [--repeat <N>] [--out <file>]",
    );
    return;
  }
  if (!process.env.npm_execpath) throw new Error("Use npm run gate");
  const startedAt = new Date().toISOString();
  const headCommit = git(root, "rev-parse", "HEAD").trim();
  const baseRef = options.base ?? (options.all ? "HEAD" : "main");
  const base = git(root, "rev-parse", "--verify", "--end-of-options", `${baseRef}^0`).trim();
  const baseCommit = git(root, "merge-base", base, headCommit).trim();
  const output = resolve(
    options.out ?? join(root, ".yoke", "gate-reports", startedAt.replaceAll(":", "-") + ".json"),
  );
  const changedPaths = changedPathsSince(root, baseCommit, output);
  const results = await mkdtemp(join(tmpdir(), "yoke-gate-"));
  const steps = [];
  try {
    const failed = new Set();
    for (const check of selectChecks(changedPaths, options)) {
      const prerequisites = (check.requires ?? []).filter((id) => failed.has(id));
      const attempts = check.layer && !prerequisites.length ? options.repeat : 1;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const step = await runCheck(check, attempt, results, prerequisites);
        steps.push(step);
        if (step.status !== "passed") failed.add(check.id);
      }
    }
    const report = gateReportSchema.parse({
      schemaVersion: 1,
      baseCommit,
      headCommit,
      platform: { os: process.platform, arch: process.arch, node: process.version },
      startedAt,
      scope: options.all ? "all" : "changed",
      changedPaths,
      layers: options.requested,
      repeat: options.repeat,
      steps,
      ...summarizeSteps(steps),
    });
    await mkdir(dirname(output), { recursive: true });
    const temporary = `${output}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
      await rename(temporary, output);
    } finally {
      await rm(temporary, { force: true });
    }
    if (!report.passed) {
      const summary = steps
        .filter((step) => step.status !== "passed")
        .map(
          (step) =>
            `${step.id}(${step.status}${step.exitCode !== null ? `,exit=${step.exitCode}` : ""}${step.error ? `,${step.error}` : ""})`,
        )
        .join(", ");
      console.error(`[gate] failed steps: ${summary}`);
    }
    console.log(`[gate] ${report.passed ? "passed" : "failed"} — ${output}`);
    process.exitCode = report.passed ? 0 : 1;
  } finally {
    await rm(results, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error("[gate]", error.message);
    process.exitCode = 1;
  });
}
