import fs from "node:fs";
import path from "node:path";
export function localUploads(root: string) {
  return (urls: string[], restoredPrompt?: string) => {
    const files: Record<string, string> = {};
    // Only restored self-hosted retries lack the original image list.
    const paths =
      restoredPrompt === undefined
        ? urls.map((url) => path.join(root, path.basename(url)))
        : restoredPrompt.startsWith("[User attached image(s).")
          ? restoredPrompt.split("]\n\n", 1)[0].split("\n").slice(1)
          : [];
    for (const file of paths) {
      if (path.dirname(file) !== root || !/^\d+-[a-z0-9]+\.[\w-]+$/.test(path.basename(file)))
        continue;
      files[file] = fs.readFileSync(file).toString("base64");
    }
    return files;
  };
}
