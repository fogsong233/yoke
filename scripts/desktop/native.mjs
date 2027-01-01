import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";

const windows = process.platform === "win32";
export const helperRelativePath = windows
  ? "gstreamer/bin/yoke-desktop-native.exe"
  : "yoke-desktop-native";

export function nativeFiles(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== "native-manifest.json")
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

export function fileHash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function probeNative(folder) {
  const helper = join(folder, helperRelativePath);
  const probe = mkdtempSync(join(tmpdir(), "yoke-media-probe-"));
  try {
    const env = { ...process.env, GST_REGISTRY_1_0: join(probe, "registry.bin") };
    if (windows) {
      const prefix = join(folder, "gstreamer");
      env.PATH = [
        dirname(helper),
        process.env.SystemRoot && join(process.env.SystemRoot, "System32"),
      ]
        .filter(Boolean)
        .join(delimiter);
      env.GST_PLUGIN_PATH_1_0 = "";
      env.GST_PLUGIN_SYSTEM_PATH_1_0 = join(prefix, "lib", "gstreamer-1.0");
      env.GST_PLUGIN_SCANNER_1_0 = join(
        prefix,
        "libexec",
        "gstreamer-1.0",
        "gst-plugin-scanner.exe",
      );
    }
    const { version, encoders } = JSON.parse(
      execFileSync(helper, ["--check-media"], {
        cwd: dirname(helper),
        env,
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      }),
    );
    if (typeof version !== "string" || !Array.isArray(encoders) || encoders.length === 0)
      throw Error("Desktop media capability check failed");
    return { version, encoders };
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

export function verifyNative(folder, { development = false } = {}) {
  const metadata = JSON.parse(readFileSync(join(folder, "native-manifest.json"), "utf8"));
  const version = JSON.parse(
    readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"),
  ).version;
  if (
    metadata.platform !== process.platform ||
    metadata.arch !== process.arch ||
    metadata.version !== version
  )
    throw Error("Rebuild the desktop media helper for this target and release");
  if (metadata.profile !== "release" && !(development && metadata.profile === "debug"))
    throw Error("The desktop installer needs a release build of the media helper");
  const files = nativeFiles(folder);
  if (!files.includes(helperRelativePath) || files.length !== Object.keys(metadata.hashes).length)
    throw Error("The native media files do not match the manifest");
  for (const file of files) {
    if (metadata.hashes[file] !== fileHash(join(folder, file)))
      throw Error("Native media checksum mismatch: " + file);
  }
}
