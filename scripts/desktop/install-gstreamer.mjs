import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { developmentEnvironment, sdkVersion, sha256, windowsSdk } from "./gstreamer.mjs";

if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("This SDK installer requires Windows x64");

const folder = resolve(process.argv[2] ?? ".yoke/gstreamer-sdk");
const sdk = join(folder, windowsSdk.version);
const cached = join(folder, windowsSdk.installer);
mkdirSync(folder, { recursive: true });
if (!existsSync(join(sdk, "bin", "pkg-config.exe"))) {
  if (!existsSync(cached) || (await sha256(cached)) !== windowsSdk.sha256)
    execFileSync(
      "curl.exe",
      ["--fail", "--location", "--retry", "3", "--output", cached, windowsSdk.url],
      {
        stdio: "inherit",
        windowsHide: true,
      },
    );
  if ((await sha256(cached)) !== windowsSdk.sha256)
    throw Error("GStreamer installer checksum mismatch");
  execFileSync(
    cached,
    [
      "/portable=1",
      "/CURRENTUSER",
      "/VERYSILENT",
      "/SUPPRESSMSGBOXES",
      "/NORESTART",
      "/TYPE=devel",
      "/TASKS=",
      `/DIR=${sdk}`,
    ],
    { stdio: "inherit", windowsHide: true },
  );
}
const reported = sdkVersion(developmentEnvironment(sdk));
if (reported !== windowsSdk.version)
  throw Error(`Expected GStreamer ${windowsSdk.version}, found ${reported}`);
if (process.env.GITHUB_ENV && process.env.GITHUB_PATH) {
  appendFileSync(
    process.env.GITHUB_ENV,
    `YOKE_GSTREAMER_ROOT=${sdk}\nPKG_CONFIG_PATH=${join(sdk, "lib", "pkgconfig")}\n`,
  );
  appendFileSync(process.env.GITHUB_PATH, `${join(sdk, "bin")}\n`);
}
console.log(sdk);
