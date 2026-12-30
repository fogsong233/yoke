import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, delimiter, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("..", import.meta.url));
const win = process.platform === "win32";
if (!win && process.platform !== "linux") throw Error("Desktop capture requires Windows or Linux");
const ext = win ? ".exe" : "";
const crate = join(root, "node", "desktop-native");
const destination = join(root, "dist", "node", "bin");
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, ".yoke", "desktop-native"));
const ffmpegRelease = process.env.YOKE_FFMPEG_RELEASE;
const debug = process.argv.includes("--dev");
const multimedia = "ffmpeg" + ext;
const ffmpeg =
  process.env.YOKE_FFMPEG ??
  process.env.PATH?.split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, multimedia))
    .find(existsSync);
if (!ffmpeg || !isAbsolute(ffmpeg) || !existsSync(ffmpeg))
  throw Error("Set YOKE_FFMPEG to the absolute path of a distributable FFmpeg build.");
function ff(...args) {
  return execFileSync(ffmpeg, ["-hide_banner", ...args], { encoding: "utf8", windowsHide: true });
}
const encoders = ff("-encoders");
if (!/\blibx264\b/.test(encoders))
  throw Error("FFmpeg must include the libx264 software fallback.");
if (ffmpegRelease && new URL(ffmpegRelease).protocol !== "https:")
  throw Error("The FFmpeg release source must use HTTPS");
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--manifest-path",
    join(crate, "Cargo.toml"),
    "--target-dir",
    target,
    ...(debug ? [] : ["--release"]),
  ],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
const helper = "yoke-desktop-native" + ext;
mkdirSync(destination, { recursive: true });
const hashes = {};
for (const [name, source] of [
  [helper, join(target, debug ? "debug" : "release", helper)],
  [multimedia, ffmpeg],
]) {
  const output = join(destination, name);
  copyFileSync(source, output);
  hashes[name] = createHash("sha256").update(readFileSync(output)).digest("hex");
}
writeFileSync(
  join(destination, "native-manifest.json"),
  JSON.stringify(
    {
      version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
      platform: process.platform,
      arch: process.arch,
      profile: debug ? "debug" : "release",
      hashes,
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(join(destination, "ffmpeg-build.txt"), ff("-version") + "\n" + ff("-L"));
if (ffmpegRelease) {
  for (const suffix of ["LICENSE", "README"]) {
    copyFileSync(ffmpeg + "." + suffix, join(destination, "ffmpeg." + suffix));
  }
  writeFileSync(join(destination, "ffmpeg-source.txt"), ffmpegRelease + "\n");
}
console.log("Native desktop media built in dist/node/bin");
