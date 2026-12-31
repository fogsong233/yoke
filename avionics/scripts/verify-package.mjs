import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const npm = process.env.npm_execpath;
if (!npm) throw Error("Run npm run verify:package");
const { NODE_PATH: _, ...env } = process.env;
const temp = mkdtempSync(join(tmpdir(), "avionics-consumer-"));
function run(cwd, ...args) {
  return execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", windowsHide: true });
}
try {
  const [pkg] = JSON.parse(
    run(
      root,
      npm,
      "pack",
      "--ignore-scripts",
      "--workspaces=false",
      "--pack-destination",
      temp,
      "--json",
    ),
  );
  const files = new Set(pkg.files.map(({ path }) => path));
  for (const path of [
    "package.json",
    "README.md",
    "README.en.md",
    "LICENSE",
    "dist/harness/npm-releases.json",
    "dist/fingerprint/lmfpd-bridge.mjs",
  ]) {
    assert.ok(files.has(path), path);
    files.delete(path);
  }
  for (const path of files) assert.match(path, /^dist\/.+\.(js|d\.ts|js\.map)$/);
  writeFileSync(join(temp, "package.json"), JSON.stringify({ private: true }));
  run(
    temp,
    npm,
    "install",
    "--workspaces=false",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    join(temp, pkg.filename),
    "@types/node@" + manifest.devDependencies["@types/node"],
  );
  const lock = JSON.parse(readFileSync(join(temp, "package-lock.json"), "utf8"));
  for (const name of Object.keys(manifest.peerDependencies)) {
    assert.ok(!Object.hasOwn(lock.packages, "node_modules/" + name), name);
  }
  const consumer = createRequire(join(temp, "package.json"));
  for (const entry of Object.keys(manifest.exports)) consumer("avionics" + entry.slice(1));
  copyFileSync(join(root, "scripts", "consumer.mts"), join(temp, "consumer.mts"));
  copyFileSync(join(root, "tests", "fixtures", "acp.mjs"), join(temp, "acp.mjs"));
  run(
    temp,
    require.resolve("typescript/bin/tsc"),
    "--strict",
    "--noEmit",
    "--target",
    "ES2022",
    "--module",
    "NodeNext",
    "consumer.mts",
  );
  process.stdout.write(run(temp, "consumer.mts"));
  console.log("Verified", pkg.filename, pkg.size, "bytes without optional SDKs");
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}
