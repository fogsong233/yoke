import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";

const requireFromHost = createRequire(__filename);
const packagesKey =
  "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
const codexPackage = /^OpenAI\.Codex_(\d+)\.(\d+)\.(\d+)\.(\d+)_(?:x64|arm64|neutral)_/i;

// This optional native dependency also works in Node builds where FFI is disabled.
export function codexAppLocations(env: NodeJS.ProcessEnv): string[] {
  if (!env.SystemRoot || !isAbsolute(env.SystemRoot)) return [];
  let library: import("koffi").LibraryHandle;
  try {
    const koffi = requireFromHost("koffi") as typeof import("koffi");
    library = koffi.load(join(env.SystemRoot, "System32", "advapi32.dll"));
  } catch {
    return [];
  }
  try {
    const open = library.func(
      "long RegOpenKeyExW(void *, str16, uint32_t, uint32_t, _Out_ void **)",
    );
    const next = library.func(
      "long RegEnumKeyExW(void *, uint32_t, _Out_ void *, _Inout_ uint32_t *, void *, void *, void *, void *)",
    );
    const get = library.func(
      "long RegGetValueW(void *, str16, str16, uint32_t, void *, _Out_ void *, _Inout_ uint32_t *)",
    );
    const close = library.func("long RegCloseKey(void *)");
    const key = [null];
    const hkcu = 0xffff_ffff_8000_0001n;
    const keyRead = 0x20019;
    if (open(hkcu, packagesKey, 0, keyRead, key) !== 0) return [];
    const names = Buffer.alloc(256 * 2);
    const value = Buffer.alloc(32768 * 2);
    const matches: { location: string; version: number[] }[] = [];
    try {
      for (let i = 0; ; i++) {
        const length = [names.length / 2];
        if (next(key[0], i, names, length, null, null, null, null) !== 0) break;
        const name = names.toString("utf16le", 0, length[0] * 2);
        const entry = codexPackage.exec(name);
        if (!entry) continue;
        const bytes = [value.length];
        const regSz = 2;
        if (get(key[0], name, "PackageRootFolder", regSz, null, value, bytes) !== 0 || bytes[0] < 2)
          continue;
        const location = value.toString("utf16le", 0, bytes[0] - 2);
        if (isAbsolute(location)) matches.push({ location, version: entry.slice(1).map(Number) });
      }
    } finally {
      close(key[0]);
    }
    matches.sort(
      (a, b) =>
        b.version[0] - a.version[0] ||
        b.version[1] - a.version[1] ||
        b.version[2] - a.version[2] ||
        b.version[3] - a.version[3],
    );
    return matches.map(({ location }) => location);
  } finally {
    library.unload();
  }
}
