import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { parseArgs } from "node:util";

const { values: flags } = parseArgs({
  options: {
    runtime: { type: "string" },
    desktop: { type: "string" },
    out: { type: "string" },
    "release-url": { type: "string" },
    bundles: { type: "string" },
    "cli-only": { type: "boolean" },
    "desktop-only": { type: "boolean" },
  },
});
const windows = process.platform === "win32";
if ((!windows && process.platform !== "linux") || process.arch !== "x64")
  throw Error("Build Yoke on Windows or Linux x64");
const runtime = resolve(flags.runtime ?? "frontend/desktop/dist/runtime");
const desktop = resolve(
  flags.desktop ??
    (windows
      ? "frontend/desktop/src-tauri/target/release/yoke-desktop.exe"
      : "frontend/desktop/src-tauri/target/release/yoke-desktop"),
);
const out = resolve(flags.out ?? "dist/releases");
const distance = relative(runtime, out);
if (
  basename(runtime) !== "runtime" ||
  (!isAbsolute(distance) && distance !== ".." && !distance.startsWith(".." + sep))
)
  throw Error("Use a runtime directory and a separate release output directory");
const { version } = JSON.parse(readFileSync(join(runtime, "package.json"), "utf8"));
if (typeof version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version))
  throw Error("Invalid version");
const url = flags["release-url"];
if (url) {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !/^https:\/\/[A-Za-z0-9.\-/:_%~]+$/.test(url)
  )
    throw Error("Use an HTTPS release URL without credentials, query or fragment");
}
if (flags["cli-only"] && flags["desktop-only"]) throw Error("Choose one package mode");
if (flags.bundles && flags["cli-only"]) throw Error("Native bundles require a desktop package");
for (const file of [
  "installer.mjs",
  "cli.cjs",
  windows ? "node.exe" : "node",
  windows ? "install.ps1" : "install.sh",
  windows ? "uninstall.ps1" : "uninstall.sh",
])
  accessSync(join(runtime, file));
if (!flags["cli-only"]) {
  if (basename(desktop) !== (windows ? "yoke-desktop.exe" : "yoke-desktop"))
    throw Error("Unexpected desktop executable name");
  accessSync(desktop);
  accessSync(join(runtime, "sidecar.cjs"));
}
mkdirSync(out, { recursive: true });
async function sha256(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

for (const flavor of ["cli", "desktop"]) {
  if ((flavor === "desktop" && flags["cli-only"]) || (flavor === "cli" && flags["desktop-only"]))
    continue;
  const archive = join(out, `yoke-${version}-${process.platform}-x64-${flavor}.tar.gz`);
  const temp = join(out, randomUUID());
  try {
    const result = spawnSync(
      windows ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar",
      [
        "-czf",
        temp,
        ...(flavor === "cli" ? ["--exclude=runtime/bin", "--exclude=runtime/sidecar.cjs"] : []),
        "-C",
        dirname(runtime),
        "runtime",
        ...(flavor === "desktop" ? ["-C", dirname(desktop), basename(desktop)] : []),
        ...(flavor === "desktop" &&
        windows &&
        existsSync(join(dirname(desktop), "WebView2Loader.dll"))
          ? ["WebView2Loader.dll"]
          : []),
      ],
      { stdio: "inherit", windowsHide: true },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("Failed to create release archive");
    const digest = await sha256(temp);
    renameSync(temp, archive);
    writeFileSync(archive + ".sha256", digest + "\n");
    console.log(archive);
  } finally {
    rmSync(temp, { force: true });
  }
}
if (flags.bundles) {
  const formats = windows
    ? [
        { directory: "nsis", extension: ".exe", suffix: "-setup.exe" },
        { directory: "msi", extension: ".msi", suffix: ".msi" },
      ]
    : [
        { directory: "appimage", extension: ".AppImage", suffix: ".AppImage" },
        { directory: "deb", extension: ".deb", suffix: ".deb" },
      ];
  const checksums = [];
  for (const { directory, extension, suffix } of formats) {
    const root = join(resolve(flags.bundles), directory);
    const matches = readdirSync(root).filter((file) => file.endsWith(extension));
    if (matches.length !== 1) throw Error(`Expected one ${extension} package in ${root}`);
    const file = `yoke-${version}-${process.platform}-x64${suffix}`;
    const dest = join(out, file);
    copyFileSync(join(root, matches[0]), dest);
    checksums.push(`${await sha256(dest)}  ${file}\n`);
  }
  writeFileSync(join(out, `SHA256SUMS-${process.platform}.txt`), checksums.join(""));
}
for (const file of ["install.sh", "install.ps1"]) {
  const template = readFileSync(join(import.meta.dirname, "..", file), "utf8")
    .split("\r\n")
    .join("\n");
  const sections = template.split("@YOKE_RELEASES@");
  if (sections.length !== 2) throw Error("Expected exactly one release URL slot");
  writeFileSync(join(out, file), sections.join(url ?? "") + "\n", { mode: 0o755 });
}
writeFileSync(join(out, "LATEST"), version + "\n");
