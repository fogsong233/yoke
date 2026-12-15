import { RAW_LIMIT, RAW_TOO_LARGE, type FileQuery } from "../protocol/files";
import path from "node:path";
import fs from "node:fs";
import { resolveFilePath, readFileView } from "./repo/files";
import { fileDiff, changes } from "./repo/diff";
import { getPrInfo } from "./repo/git";
import { openInVSCode } from "./repo/vscode";
import { resolveProjectPath, findBySuffix, boardRef } from "../project/paths";

export async function deviceFile(
  { cwd, project, op, query: q, base, line }: FileQuery,
  baseDir: string,
) {
  if (op.startsWith("/api/diff")) {
    const dir = resolveFilePath(cwd, q.dir || ".");
    if (op.endsWith("/file"))
      return fileDiff(
        dir,
        { path: q.path ?? "", oldPath: q.old || undefined, untracked: q.untracked === "1" },
        q.against ?? "",
      );
    if (dir !== cwd) return changes(dir);
    return changes(
      dir,
      base === undefined ? async (branch) => (await getPrInfo(cwd, branch, 4000))?.base : base,
    );
  }
  const input = q.path || ".";
  const abs = project ? resolveProjectPath(input, cwd) : resolveFilePath(cwd, input);
  if (!abs) throw Error("Outside the project's repository");
  const ref = project ? boardRef(abs, cwd) : undefined;
  const file = await fs.promises.stat(abs).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (!file) {
    const matches = project ? await findBySuffix(input, cwd, undefined) : [];
    return { missing: true, candidates: matches.map((m) => m.ref) };
  }
  const config = await fs.promises.stat(path.join(baseDir, "config.toml"));

  if (config.dev === file.dev && config.ino === file.ino)
    throw Error("Private device configuration");
  if (op === "/api/open") {
    if (!file.isFile()) throw Error("Not a file");
    await openInVSCode(abs, line);
    return { opened: abs };
  }
  if (op.endsWith("/raw")) {
    if (!file.isFile()) throw Error("Not a regular file");
    if (file.size >= RAW_LIMIT) throw Error(RAW_TOO_LARGE);
    const handle = await fs.promises.open(abs, "r");
    try {
      const current = await handle.stat();
      if (current.dev !== file.dev || current.ino !== file.ino || current.size !== file.size)
        throw Error("Source changed");
      const bytes = Buffer.alloc(file.size);
      for (let offset = 0; offset < bytes.length;) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw Error("Source changed");
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== file.size) throw Error("Source changed");
      return { raw: bytes.toString("base64") };
    } finally {
      await handle.close();
    }
  }
  return { ...(await readFileView(abs)), ...(project && { ref }) };
}
