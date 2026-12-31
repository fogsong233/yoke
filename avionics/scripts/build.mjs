import { spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const output = join(root, "dist");
if (lstatSync(output, { throwIfNoEntry: false })) {
  if (realpathSync(output) !== output)
    throw new Error("Expected avionics's build directory inside the package");
  rmSync(output, { recursive: true });
}

const require = createRequire(import.meta.url);
const result = spawnSync(
  process.execPath,
  [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.build.json"],
  {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  },
);
if (result.error) throw result.error;
if (result.status === 0) {
  const bridgeDest = join(output, "fingerprint", "lmfpd-bridge.mjs");
  mkdirSync(join(output, "fingerprint"), { recursive: true });
  copyFileSync(join(root, "src", "fingerprint", "lmfpd-bridge.mjs"), bridgeDest);
}
process.exitCode = result.status ?? 1;
