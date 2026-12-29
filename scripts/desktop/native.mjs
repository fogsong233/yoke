import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
  for (const program of ["yoke-desktop-native", "ffmpeg"]) {
    const name = process.platform === "win32" ? program + ".exe" : program;
    const hash = createHash("sha256")
      .update(readFileSync(join(folder, name)))
      .digest("hex");
    if (metadata.hashes[name] !== hash) throw Error("Native media checksum mismatch: " + name);
  }
}
