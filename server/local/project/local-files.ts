import { storageLayout } from "../config/storage";
import * as fs from "node:fs";
import * as path from "node:path";

export function directory(base: string, parts: string[], create = false) {
  let dir = base;
  for (const name of parts) {
    if (!name || /^[.]+$|[/\\:\p{Cc}]|[. ]$/u.test(name)) throw Error("Invalid library directory");
    dir = path.join(dir, name);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw Error("Linked library directories are unavailable");
  }
  return dir;
}

export function read(file: string, max: number) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(max))
    throw Error("Not a library file");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (
      opened.ino !== stat.ino ||
      opened.dev !== stat.dev ||
      opened.nlink !== 1n ||
      opened.size !== stat.size
    )
      throw Error("Changed library file");
    const size = Number(stat.size);
    const data = Buffer.alloc(size);
    if (fs.readSync(fd, data) !== size) throw Error("Incomplete library file");
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

export function projectNote(base: string, projectId: string, ref: string) {
  if (!/^notes(\/|$)/.test(ref)) throw Error("Invalid note");
  const parts = ref.replace(/\/$/, "").split("/");
  const name = parts.pop()!;
  if (!name || /^[.]+$|[/\\:\p{Cc}]|[. ]$/u.test(name)) throw Error("Invalid note");
  const parent = directory(base, [storageLayout(base).name, "projects", projectId, ...parts]);
  const target = path.join(parent, name);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isDirectory()) {
    const entries = fs.readdirSync(target, { withFileTypes: true }).flatMap((item) => {
      if (/[/\\:\p{Cc}]|[. ]$/u.test(item.name)) return [];
      if (item.isDirectory()) return [{ name: item.name, dir: true, size: 0 }];
      if (!item.isFile() || !item.name.endsWith(".md")) return [];
      const file = fs.lstatSync(path.join(target, item.name), { throwIfNoEntry: false });
      return file?.isFile() && file.nlink === 1
        ? [{ name: item.name, dir: false, size: file.size }]
        : [];
    });
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    return { kind: "dir", path: ref, entries, truncated: false };
  }
  if (!name.endsWith(".md")) throw Error("Invalid note");
  return {
    kind: "text",
    path: ref,
    content: read(target, 2 * 1024 * 1024).toString("utf8"),
    truncated: false,
  };
}
