import { spawnSync } from "node:child_process";
import {
  accessSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { verifyNative } from "./native.mjs";
import { checksums } from "./checksums.mjs";

const root = resolve(import.meta.dirname, "../..");
const desktop = join(root, "frontend/desktop");
const output = join(desktop, "dist");
const runtime = join(output, "runtime");
const windows = process.platform === "win32";
const node = windows ? "node.exe" : "node";
const name = windows ? "node-win-x64" : "node-linux-x64";
const cli = join(desktop, "node_modules/@tauri-apps/cli/tauri.js");
const bundles = windows ? "nsis,msi" : "appimage,deb";
const platform = windows ? "win32-x64" : "linux-x64";
const args = process.argv.slice(2);
const npm = process.env.npm_execpath;
const { YOKE_UPDATE_URL: endpoint, YOKE_UPDATE_PUBKEY: pubkey } = process.env;

function run(script, ...args) {
  const env = windows
    ? process.env
    : {
        ...process.env,
        NO_STRIP: process.env.NO_STRIP ?? "true",
        APPIMAGE_EXTRACT_AND_RUN: process.env.APPIMAGE_EXTRACT_AND_RUN ?? "1",
      };
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: "inherit",
    cwd: desktop,
    env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if ((!windows && process.platform !== "linux") || process.arch !== "x64")
  throw Error("Build on the target Windows or Linux x64 host");
if (!npm) throw Error("Use npm run build:desktop");
if (endpoint || pubkey) {
  if (!endpoint || !pubkey || new URL(endpoint).protocol !== "https:")
    throw Error("Set both YOKE_UPDATE_URL (HTTPS) and YOKE_UPDATE_PUBKEY");
}

for (const path of [
  "dist/node/package-lock.json",
  "dist/server/webview/index.html",
  "avionics/dist/index.js",
])
  accessSync(join(root, path));
const native = join(root, "dist/node/bin");
if (!args.includes("--stage")) verifyNative(native);

rmSync(output, { recursive: true, force: true, maxRetries: 5 });
mkdirSync(runtime, { recursive: true });
for (const file of [
  "package.json",
  "package-lock.json",
  "history-worker.js",
  "plugin-readonly-worker.js",
  "skills",
])
  cpSync(join(root, "dist/node", file), join(runtime, file), { recursive: true });
if (existsSync(native)) {
  cpSync(native, join(runtime, "bin"), { recursive: true });
  verifyNative(join(runtime, "bin"), { development: args.includes("--stage") });
}
cpSync(join(root, "dist/server/webview"), join(runtime, "webview"), { recursive: true });
cpSync(join(desktop, "node_modules", name, "bin", node), join(runtime, node));
cpSync(join(desktop, "LICENSE-node.txt"), join(runtime, "LICENSE-node.txt"));
cpSync(join(root, "LICENSE"), join(runtime, "LICENSE.txt"));
run(
  npm,
  "ci",
  "--prefix",
  runtime,
  "--workspaces=false",
  "--omit=dev",
  "--ignore-scripts",
  "--no-fund",
  "--no-audit",
  "--prefer-offline",
);
const manifest = JSON.parse(readFileSync(join(runtime, "package.json"), "utf8"));
manifest.version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
writeFileSync(join(runtime, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
const external = Object.keys(manifest.dependencies);
for (const dependency of external) {
  const file = join(runtime, "node_modules", dependency, "package.json");
  if (JSON.parse(readFileSync(file, "utf8")).version !== manifest.dependencies[dependency])
    throw Error("Wrong dependency " + dependency);
}
for (const sdk of [
  "@anthropic-ai/claude-agent-sdk",
  "@cursor/sdk",
  "@openai/codex",
  "@roamhq/wrtc",
])
  accessSync(join(runtime, "node_modules", sdk + "-" + platform, "package.json"));
const qoder = join(runtime, "node_modules/@qodercn-ai/qodercn-agent-sdk");
// Avionics uses Qoder's process transport. Its default postinstall only prepares the Worker.
process.env.QODER_INSTALL_BUNDLED_CLI = "1";
delete process.env.QODER_SKIP_DOWNLOAD;
delete process.env.QODER_SKIP_CHECKSUM;
delete process.env.QODER_CLI_VERSION;
delete process.env.QODER_CLI_PLATFORM;
run(join(qoder, "scripts/postinstall.cjs"));
accessSync(join(qoder, "dist/_bundled", windows ? "qoderclicn.exe" : "qoderclicn"));
// Avionics runs Qoder in process mode (dist/_bundled/qoderclicn); prune the
// unused worker bundle, whose musl-linked sharp prebuilds break glibc AppImage
// dependency scanning.
rmSync(join(qoder, "dist/_worker"), { recursive: true, force: true });
for (const source of [
  "installer/installer.mjs",
  "installer/windows.ps1",
  "install.sh",
  "install.ps1",
  "uninstall.sh",
  "uninstall.ps1",
])
  cpSync(join(root, "scripts", source), join(runtime, source.split("/").at(-1)));
await build({
  entryPoints: {
    sidecar: join(import.meta.dirname, "sidecar.ts"),
    cli: join(root, "scripts/runtime/cli.ts"),
  },
  outdir: runtime,
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  target: "node26",
  external,
});
cpSync(join(desktop, "ui"), join(output, "setup"), {
  recursive: true,
  filter: (path) => !/\.(mjs|ts|json)$/.test(path),
});
cpSync(join(root, "frontend/webview/public/yoke-icon.svg"), join(output, "setup/yoke-icon.svg"));
await build({
  entryPoints: [join(desktop, "ui/setup.mjs")],
  outfile: join(output, "setup/setup.js"),
  bundle: true,
});
run(cli, "icon", "../webview/public/yoke-icon.svg", "-o", "dist/icons");
if (!args.includes("--stage")) {
  const config = endpoint
    ? {
        plugins: { updater: { endpoints: [endpoint], pubkey, requireSignedVersion: true } },
        bundle: { createUpdaterArtifacts: true },
      }
    : {};
  writeFileSync(join(output, "release.json"), JSON.stringify(config));
  run(
    cli,
    "build",
    "--ci",
    "--config",
    join(output, "release.json"),
    "--bundles",
    bundles,
    ...args,
    "--",
    "--locked",
  );
  const target = resolve(desktop, process.env.CARGO_TARGET_DIR ?? "src-tauri/target");
  await checksums(join(target, "release/bundle"));
}
