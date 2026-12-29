import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checksums(bundle) {
  const lines = [];
  const formats =
    process.platform === "win32"
      ? { nsis: ".exe", msi: ".msi" }
      : { appimage: ".AppImage", deb: ".deb" };
  for (const [dir, extension] of Object.entries(formats)) {
    const files = (await readdir(join(bundle, dir))).filter((file) => file.endsWith(extension));
    if (!files.length) throw Error("Missing " + extension + " installer");
    for (const file of files.sort()) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(join(bundle, dir, file))) hash.update(chunk);
      lines.push(`${hash.digest("hex")}  ${dir}/${file}\n`);
    }
  }
  await writeFile(join(bundle, "SHA256SUMS"), lines.join(""));
}
