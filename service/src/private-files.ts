import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

function windowsPermissions() {
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const user = execFileSync(path.join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const sid = /"(S-1-[\d-]+)"$/.exec(user.trim())?.[1];
  if (!sid) throw new Error("Cannot identify current Windows user");

  const ffi = process.getBuiltinModule("node:ffi");
  const { functions: security } = ffi.dlopen(path.join(system, "advapi32.dll"), {
    ConvertStringSecurityDescriptorToSecurityDescriptorW: {
      arguments: ["pointer", "u32", "pointer", "pointer"],
      return: "i32",
    },
    SetFileSecurityW: { arguments: ["pointer", "u32", "pointer"], return: "i32" },
  });
  const { functions: kernel } = ffi.dlopen(path.join(system, "kernel32.dll"), {
    LocalFree: { arguments: ["pointer"], return: "pointer" },
  });
  function descriptor(flags: string) {
    const sddl = Buffer.from(`D:P(A;${flags};FA;;;${sid})\0`, "utf16le");
    const out = Buffer.alloc(8);
    const size = Buffer.alloc(4);
    if (!security.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out, size))
      throw new Error("Invalid private security descriptor");
    const address = out.readBigUInt64LE();
    try {
      return ffi.toBuffer(address, size.readUInt32LE(), true);
    } finally {
      kernel.LocalFree(address);
    }
  }
  const file = descriptor("");
  const directory = descriptor("OICI");
  return (name: string, isDirectory: boolean) => {
    const target = Buffer.from(path.toNamespacedPath(path.resolve(name)) + "\0", "utf16le");
    const protectedDacl = 0x80000004;
    if (!security.SetFileSecurityW(target, protectedDacl, isDirectory ? directory : file))
      throw new Error(`Cannot set private ACL on ${name}`);
  };
}

let restrict: ReturnType<typeof windowsPermissions> | undefined;

export function makePrivate(file: string): void {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error(`Expected a regular private file: ${file}`);
  if (process.platform === "win32") (restrict ??= windowsPermissions())(file, false);
  else if ((stat.mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600);
}

function restrictDirectory(dir: string): void {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Expected a private directory: ${dir}`);
  (restrict ??= windowsPermissions())(dir, true);
}

export function writePrivateFile(file: string, content: string, beforeRename?: () => void): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // A reader that opened the temp file before its ACL was set could keep that handle.
  const staging = process.platform === "win32" ? fs.mkdtempSync(file + ".") : undefined;
  const tmp = staging ? path.join(staging, "data") : `${file}.${randomUUID()}.tmp`;
  try {
    if (staging) restrictDirectory(staging);
    fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    if (staging) makePrivate(tmp);
    beforeRename?.();
    fs.renameSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") fs.rmSync(tmp, { force: true });
    throw e;
  } finally {
    if (staging) fs.rmdirSync(staging);
  }
}

export function prepareDatabase(file: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // SQLite creates and recreates WAL and SHM with the directory's ACL on Windows.
  if (process.platform === "win32") restrictDirectory(dir);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (fs.existsSync(file + suffix)) makePrivate(file + suffix);
  }
}
