import { TransferFailure } from "yoke-wire/protocol/failure";
import { configurationFile } from "yoke-wire/runtime-storage";
import {
  RAW_LIMIT,
  type Changes,
  type FileDiff,
  type FileQuery,
  type FileView,
} from "yoke-wire/protocol/files";
import type { GitInfo, PrInfo } from "yoke-wire/protocol/git";
import path from "node:path";
import fs from "node:fs";

export interface DeviceRepository {
  completeDirs(prefix: string): string[];
  resolveWorkspacePath(
    input: string,
    options?: { root?: string; createIfMissing?: boolean },
  ): string | null;
  gitHead(cwd: string): Promise<string | undefined>;
  gitCommitsSince(cwd: string, commit: string): Promise<number | undefined>;
  gitStatus(cwd: string): Promise<GitInfo | null>;
  gitWorktrees(cwd: string): Promise<string[]>;
  getPrInfo(cwd: string, branch: string | null, timeout?: number): Promise<PrInfo | null>;
  repositoryRoot(cwd: string): string;
  resolveFilePath(cwd: string, input: string): string;
  readFileView(file: string): Promise<FileView>;
  fileDiff(
    cwd: string,
    file: { path: string; oldPath?: string; untracked: boolean },
    against: string,
  ): Promise<FileDiff>;
  changes(
    cwd: string,
    base?: string | null | ((branch: string | null) => Promise<string | null | undefined>),
  ): Promise<Changes>;
  openInVSCode(file: string, line?: number): Promise<void>;
  resolveProjectPath(input: string, root: string): string | null;
  findBySuffix(
    input: string,
    root: string,
    notesDir: string | undefined,
  ): Promise<Array<{ ref: string }>>;
  boardRef(file: string, root: string): string;
}

export async function deviceFile(
  { cwd, project, op, query: q, base, line }: FileQuery,
  baseDir: string,
  repo: DeviceRepository,
) {
  if (op.startsWith("/api/diff")) {
    const dir = repo.resolveFilePath(cwd, q.dir || ".");
    if (op.endsWith("/file"))
      return repo.fileDiff(
        dir,
        { path: q.path ?? "", oldPath: q.old || undefined, untracked: q.untracked === "1" },
        q.against ?? "",
      );
    if (dir !== cwd) return repo.changes(dir);
    return repo.changes(
      dir,
      base === undefined ? async (branch) => (await repo.getPrInfo(cwd, branch, 4000))?.base : base,
    );
  }
  const input = q.path || ".";
  const abs = project ? repo.resolveProjectPath(input, cwd) : repo.resolveFilePath(cwd, input);
  if (!abs) throw Error("Outside the project's repository");
  const ref = project ? repo.boardRef(abs, cwd) : undefined;
  const file = await fs.promises.stat(abs, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (!file) {
    const matches = (await repo.findBySuffix?.(input, cwd, undefined)) ?? [];
    return { missing: true, candidates: matches.map((m) => m.ref) };
  }
  const config = await fs.promises.stat(configurationFile(baseDir, path.join), { bigint: true });

  if (config.dev === file.dev && config.ino === file.ino)
    throw new TransferFailure("private_configuration");
  if (op === "/api/open") {
    if (!file.isFile()) throw Error("Not a file");
    await repo.openInVSCode(abs, line);
    return { opened: abs };
  }
  if (op.endsWith("/raw")) {
    if (!file.isFile()) throw Error("Not a regular file");
    if (file.size >= BigInt(RAW_LIMIT)) throw new TransferFailure("raw_too_large");
    const handle = await fs.promises.open(abs, "r");
    try {
      const current = await handle.stat({ bigint: true });
      if (current.dev !== file.dev || current.ino !== file.ino || current.size !== file.size)
        throw new TransferFailure("source_changed");
      const bytes = Buffer.alloc(Number(file.size));
      for (let offset = 0; offset < bytes.length;) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw new TransferFailure("source_changed");
        offset += bytesRead;
      }
      if ((await handle.stat({ bigint: true })).size !== file.size)
        throw new TransferFailure("source_changed");
      return { raw: bytes.toString("base64") };
    } finally {
      await handle.close();
    }
  }
  return { ...(await repo.readFileView(abs)), ...(project && { ref }) };
}
