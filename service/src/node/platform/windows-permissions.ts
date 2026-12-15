import { execFileSync } from "node:child_process";
import * as path from "node:path";

export function windowsPermissions() {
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
