import { createContext } from "react";
import { DRIVE } from "../core/file-path";

// Opens a file reference ("src/a.ts:12-20", "/tmp/report.md") in the file
// viewer; null outside a workspace view, where references stay plain text.
export const FileOpenContext = createContext<((ref: string) => void) | null>(null);

export interface FileRef {
  path: string;
  line?: number;
  endLine?: number;
}

// Extensions that make a bare "name.ext" read as a file rather than code
// ("ws.send" is not one).
export const FILE_EXT =
  /\.(tsx?|jsx?|mjs|cjs|json|jsonl|md|mdx|txt|log|cpp|cppm|cc|cxx|c|h|hpp|hh|hxx|ixx|cu|cuh|py|rs|go|java|kt|swift|rb|lua|sh|bash|zsh|fish|toml|ya?ml|ini|cfg|conf|css|scss|html?|xml|svg|sql|diff|patch|cmake|lock|csv|tex|bib|proto|zig|nix|png|jpe?g|gif|webp|pdf)$/i;
// Files known by name alone.
export const FILE_NAME =
  /^(Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|LICENSE|README|CHANGELOG|\.gitignore|\.gitattributes|\.gitmodules|\.editorconfig|\.prettierrc|\.prettierignore|\.npmrc|\.nvmrc|\.clang-format|\.clang-tidy|\.clangd|\.env(\.\w+)?)$/;
// Keep the prose matcher conservative. Explicit links and code can name drives.
const NOT_A_PATH = /[\\*+?^$|(){}<>"'`,;]|^[A-Za-z]:\//;
// "example.com/index.html" is a site, not a folder.
const DOMAIN = /^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|app|ai|co|cn|me|so)$/i;

// "path", "path:12", "path:12-20", "path:12:5", "path#L12-L20", "path#12";
// another anchor ("guide.md#setup") is dropped.
export function parseFileRef(text: string): FileRef | null {
  const s = text.trim();
  if (!s || /\s/.test(s) || s.includes("://") || NOT_A_PATH.test(s)) return null;
  const ref = fileTarget(withoutSection(s));
  const { path } = ref;
  const anchored = /^(\/|~\/|\.\.?\/)/.test(path);
  const segments = path.split("/");
  const last = segments.at(-1) ?? "";
  // A slash command or a route ("/compact"), not a folder.
  if (/^\/[^/.]+$/.test(path)) return null;
  if (!anchored && DOMAIN.test(segments[0]) && segments.length > 1) return null;
  if (segments.length === 1 && /^\.[^.]+$/.test(last) && !FILE_NAME.test(last)) return null;
  if (!anchored && !path.endsWith("/") && !FILE_EXT.test(last) && !FILE_NAME.test(last)) {
    return null;
  }
  return ref;
}

// Explicit links can name paths with spaces, drive letters and arbitrary extensions.
export function fileTarget(s: string): FileRef {
  const m = /^(.+?)(?::(\d+)(?:-(\d+))?(?::\d+)?|#L?(\d+)(?:-L?(\d+))?)?$/.exec(s);
  if (!m) return { path: s };
  const path = m[1];
  const line = Number(m[2] ?? m[4]) || undefined;
  const endLine = Number(m[3] ?? m[5]) || undefined;
  return { path, ...(line && { line }), ...(endLine && endLine > (line ?? 0) && { endLine }) };
}

// What a markdown link points at, as a file reference to open: its href
// decoded, without "file://" or a query. Null for other schemes and for
// anchors within the page.
export function linkFileRef(href: string): string | null {
  let s = href
    .trim()
    .replace(/\?[^#]*/, "")
    .replace(/#(?!L?\d+(?:-L?\d+)?$).*$/, "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // A literal percent sign in the filename.
  }
  s = s.trim().replaceAll("\\", "/");
  if (/^file:\/\//i.test(s)) {
    s = s.slice(7).replace(/^localhost\//i, "/");
    if (!s.startsWith("/") && !DRIVE.test(s)) return null;
  } else {
    s = s.replace(/^(?:sandbox|file):(?=\/)/i, "");
  }
  s = s.replace(/^\/(?=[a-z]:\/)/i, "");
  if (!s || s.startsWith("#") || s.startsWith("//") || /[\0\r\n]/.test(s)) return null;
  if (!DRIVE.test(s) && /^[a-z][a-z0-9+-]*:(?!\d)/i.test(s)) return null;
  return s;
}

export { DRIVE };

function withoutSection(path: string) {
  if (FILE_EXT.test(path)) return path;
  return path.replace(/#(?!L?\d+(?:-L?\d+)?$)[\w.-]*$/, "");
}

export function inlineFileRef(text: string): string | null {
  if (/^(?:file|sandbox):\//i.test(text)) return linkFileRef(text);
  const s = text.replaceAll("\\", "/");
  if (s.startsWith("//")) return null;
  if (!DRIVE.test(s) && !parseFileRef(s)) return null;
  return withoutSection(s);
}
