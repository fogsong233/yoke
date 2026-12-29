import * as path from "node:path";
import type { GitInfo } from "agent-team-wire/protocol/git";
import type { StreamEvent } from "agent-team-wire/protocol/session";
import type { Workspace } from "./workspace";

export interface WorktreeEntry {
  path: string;
  branch: string | null;
  dirty: number;
  ahead: number;
  behind: number;
  current: boolean;
}

export interface WorkingDirHint {
  path: string;
  kind: "file" | "dir";
}

const WRITE_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "edit_file",
  "write_file",
  "write_to_file",
  "create_file",
  "patch_file",
  "apply_patch",
  "filechange",
  "file_change",
  "replace_file_content",
  "multi_replace_file_content",
]);

const SHELL_TOOLS = new Set([
  "bash",
  "run",
  "run_command",
  "shell",
  "shell_command",
  "powershell",
  "terminal",
  "commandexecution",
  "exec_command",
  "mcp__panel__run",
]);

const IGNORED_SEGMENTS = [
  "/.gemini/",
  "/appdata/",
  "/temp/",
  "/tmp/",
  "/var/tmp/",
  "/.agent-team/",
  "/.git/",
  "/node_modules/",
];

function fromMsys(raw: string): string {
  const m = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(raw);
  if (!m) return raw;
  return `${m[1].toUpperCase()}:/${m[2] ?? ""}`;
}

export function isWindowsStylePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

export function normalizeFsPath(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return "";
  const converted = fromMsys(trimmed);
  if (isWindowsStylePath(converted)) {
    const norm = path.win32.normalize(converted.replaceAll("/", "\\"));
    return norm.length > 3 ? norm.replace(/\\+$/, "") : norm;
  }
  const norm = path.posix.normalize(converted.replaceAll("\\", "/"));
  return norm.length > 1 ? norm.replace(/\/+$/, "") : norm;
}

function comparablePath(p: string): string {
  const norm = normalizeFsPath(p).replaceAll("\\", "/");
  return isWindowsStylePath(norm) ? norm.toLowerCase() : norm;
}

export function sameFsPath(a: string, b: string): boolean {
  if (!a || !b) return false;
  return comparablePath(a) === comparablePath(b);
}

export function isInsideFsPath(root: string, target: string): boolean {
  const r = comparablePath(root);
  const t = comparablePath(target);
  if (!r || !t) return false;
  if (r === t) return true;
  const prefix = r.endsWith("/") ? r : `${r}/`;
  return t.startsWith(prefix);
}

export function isIgnoredHintPath(p: string): boolean {
  const lower = `/${comparablePath(p).toLowerCase()}/`;
  if (lower.startsWith("//tmp/") || lower.startsWith("//var/tmp/")) return true;
  return IGNORED_SEGMENTS.some((seg) => lower.includes(seg));
}

export function matchLongestRoot(roots: readonly string[], target: string): string | undefined {
  let best: string | undefined;
  let bestLen = -1;
  for (const root of roots) {
    if (!root || !isInsideFsPath(root, target)) continue;
    const len = comparablePath(root).length;
    if (len > bestLen) {
      best = root;
      bestLen = len;
    }
  }
  return best;
}

function isAbsoluteAny(p: string): boolean {
  return isWindowsStylePath(p) || p.startsWith("/");
}

function resolveAgainstBase(candidate: string, baseCwd: string): string | null {
  const cleaned = candidate.trim().replace(/^["']|["']$/g, "");
  if (!cleaned || cleaned.includes("\n") || cleaned.includes("\r") || /^https?:\/\//i.test(cleaned))
    return null;
  const converted = fromMsys(cleaned);
  if (isAbsoluteAny(converted)) return normalizeFsPath(converted);
  if (!baseCwd) return null;
  const win = isWindowsStylePath(baseCwd);
  const resolved = win
    ? path.win32.resolve(baseCwd, converted)
    : path.posix.resolve(baseCwd, converted);
  return normalizeFsPath(resolved);
}

function dirnameAny(filePath: string): string {
  return isWindowsStylePath(filePath) ? path.win32.dirname(filePath) : path.posix.dirname(filePath);
}

function extractCommandText(content: string): string {
  const fenced = /```[^\n]*\n([\s\S]*?)```/.exec(content);
  if (fenced) {
    const body = fenced[1].trim();
    if (body.startsWith("{")) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        for (const key of ["CommandLine", "command", "cmd"]) {
          if (typeof parsed[key] === "string") return parsed[key];
        }
      } catch {
        // Fall through to raw body.
      }
    }
    return body;
  }
  return content;
}

function extractWritePaths(content: string): string[] {
  const out: string[] = [];
  const jsonFence = /```json\s*\n([\s\S]*?)```/i.exec(content);
  if (jsonFence) {
    try {
      const parsed = JSON.parse(jsonFence[1]) as Record<string, unknown>;
      for (const key of ["file_path", "Path", "TargetFile", "path", "filePath"]) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) out.push(value.trim());
      }
    } catch {
      // Ignore malformed JSON blocks.
    }
  }
  const backtick = /^\*\*[^*]+\*\*\s+`([^`\n]+)`/.exec(content.trim());
  if (backtick?.[1]) out.push(backtick[1].trim());
  const patch = /^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+)$/gm;
  let patchMatch: RegExpExecArray | null;
  while ((patchMatch = patch.exec(content)) !== null) {
    if (patchMatch[1]?.trim()) out.push(patchMatch[1].trim());
  }
  // Codex fileChange format: **Edit**\n```\n~ <path>\n+ <path>\n```
  const codexChange = /^\*\*Edit\*\*\s*\r?\n```\s*\r?\n([\s\S]*?)```/i.exec(content.trim());
  if (codexChange) {
    for (const line of codexChange[1].split(/\r?\n/)) {
      const m = /^[~+-]\s+(.+)$/.exec(line.trim());
      if (m?.[1] && !m[1].startsWith("++") && !m[1].startsWith("--")) {
        const candidate = m[1].trim();
        if (candidate) out.push(candidate);
      }
    }
  }
  return out;
}

function tokenizeArgs(line: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function isStaticDirToken(tok: string): boolean {
  if (!tok || tok === "-" || tok === "~" || tok === "~/" || tok === "." || tok === "..")
    return false;
  if (/[$%*?<>]/.test(tok)) return false;
  return true;
}

function extractGitWorktreeCommandTarget(command: string): string | null {
  const lines = command.split(/[\r\n;&|]+/);
  let cdTarget: string | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const tokens = tokenizeArgs(line);
    if (!tokens.length) continue;

    // Direct shell directory switches: cd, pushd, Set-Location, sl
    const cmd = tokens[0].toLowerCase();
    if (cmd === "cd" || cmd === "pushd" || cmd === "set-location" || cmd === "sl") {
      let idx = 1;
      while (idx < tokens.length) {
        const flag = tokens[idx].toLowerCase();
        if (
          flag === "/d" ||
          flag === "-d" ||
          flag === "-p" ||
          flag === "-l" ||
          flag === "-path" ||
          flag === "-literalpath" ||
          flag === "--"
        ) {
          idx++;
          continue;
        }
        break;
      }
      const target = tokens[idx];
      if (target && isStaticDirToken(target)) cdTarget = target;
    }

    if (!/\bgit\b/i.test(line)) continue;
    const gitIdx = tokens.findIndex((t) => /^(?:git|git\.exe)$/i.test(t));
    if (gitIdx < 0) continue;

    let dashC: string | null = null;
    let i = gitIdx + 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      if (flag === "-C" && i + 1 < tokens.length) {
        dashC = tokens[i + 1];
        i += 2;
      } else if (flag.startsWith("-C") && flag.length > 2) {
        dashC = flag.slice(2);
        i += 1;
      } else if (
        (flag === "-c" || flag === "--git-dir" || flag === "--work-tree") &&
        i + 1 < tokens.length
      ) {
        i += 2;
      } else {
        i += 1;
      }
    }
    const sub = tokens[i];
    if (!sub) continue;

    if (sub === "worktree" && tokens[i + 1] === "add") {
      let j = i + 2;
      while (j < tokens.length) {
        const tok = tokens[j];
        if (tok === "--") {
          j++;
          break;
        }
        if (tok === "-b" || tok === "-B" || tok === "--reason" || tok === "--orphan") {
          j += 2;
          continue;
        }
        if (tok.startsWith("-")) {
          j++;
          continue;
        }
        return tok;
      }
      if (j < tokens.length) return tokens[j];
    }

    if (dashC && /^(?:switch|checkout|commit|add|apply|cherry-pick|merge|rebase)$/i.test(sub)) {
      return dashC;
    }
  }
  return cdTarget;
}

export function extractWorkingDirectoryHint(
  event: StreamEvent,
  baseCwd: string,
): WorkingDirHint | null {
  if (event.kind !== "tool_use") return null;

  if (event.toolInput?.file_path && WRITE_TOOLS.has(event.toolInput.tool.toLowerCase())) {
    const resolved = resolveAgainstBase(event.toolInput.file_path, baseCwd);
    if (resolved && !isIgnoredHintPath(resolved)) return { path: resolved, kind: "file" };
    return null;
  }

  const tool = (event.toolName ?? "").trim().toLowerCase();
  const baseTool = tool.includes("__") ? tool.split("__").at(-1)! : tool;

  if (WRITE_TOOLS.has(tool) || WRITE_TOOLS.has(baseTool)) {
    for (const raw of extractWritePaths(event.content)) {
      const resolved = resolveAgainstBase(raw, baseCwd);
      if (resolved && !isIgnoredHintPath(resolved)) return { path: resolved, kind: "file" };
    }
    return null;
  }

  if (SHELL_TOOLS.has(tool) || SHELL_TOOLS.has(baseTool)) {
    const cmd = extractCommandText(event.content);
    const raw = extractGitWorktreeCommandTarget(cmd);
    if (!raw) return null;
    const resolved = resolveAgainstBase(raw, baseCwd);
    if (resolved && !isIgnoredHintPath(resolved)) return { path: resolved, kind: "dir" };
  }

  return null;
}

export interface CwdTrackerHost {
  workspace(id: string): Workspace | undefined;
  projectRoot(w: Workspace): string | undefined;
  resolveDir(w: Workspace, dir: string): Promise<{ cwd: string; root?: string } | null>;
  listTrees(w: Workspace, root: string): Promise<string[]>;
  gitStatus(w: Workspace, cwd: string): Promise<GitInfo | null>;
  applyCwd(w: Workspace, cwd: string): void;
}

export class WorkspaceCwdTracker {
  private readonly inFlight = new Set<string>();
  private readonly pending = new Map<string, WorkingDirHint>();

  constructor(private readonly host: CwdTrackerHost) {}

  observe(w: Workspace, event: StreamEvent): void {
    if (
      w.task ||
      w.isArchived ||
      w.view?.mode === "standalone" ||
      w.projectLink?.role === "lead" ||
      w.projectLink?.isolated
    ) {
      return;
    }
    const hint = extractWorkingDirectoryHint(event, w.cwd);
    if (!hint) return;
    if (w.cwd && isInsideFsPath(w.cwd, hint.path)) return;
    this.pending.set(w.id, hint);
    if (!this.inFlight.has(w.id)) void this.drain(w.id);
  }

  private async drain(workspaceId: string): Promise<void> {
    this.inFlight.add(workspaceId);
    try {
      while (this.pending.has(workspaceId)) {
        const hint = this.pending.get(workspaceId)!;
        this.pending.delete(workspaceId);
        const w = this.host.workspace(workspaceId);
        if (!w || w.task || w.isArchived || w.view?.mode === "standalone") break;
        if (w.cwd && isInsideFsPath(w.cwd, hint.path)) continue;
        const target = await this.resolveGitWorktreeRoot(w, hint).catch(() => null);
        const current = this.host.workspace(workspaceId);
        if (
          !target ||
          !current ||
          current !== w ||
          current.task ||
          current.isArchived ||
          sameFsPath(target, current.cwd)
        ) {
          continue;
        }
        this.host.applyCwd(current, target);
      }
    } finally {
      this.inFlight.delete(workspaceId);
      if (this.pending.has(workspaceId)) void this.drain(workspaceId);
    }
  }

  private async resolveGitWorktreeRoot(w: Workspace, hint: WorkingDirHint): Promise<string | null> {
    const dir = hint.kind === "file" ? dirnameAny(hint.path) : hint.path;
    const candidates: string[] = [];
    const seen = new Set<string>();
    const addTrees = (trees: readonly string[]) => {
      for (const tree of trees) {
        const norm = normalizeFsPath(tree);
        const key = comparablePath(norm);
        if (norm && !seen.has(key)) {
          seen.add(key);
          candidates.push(norm);
        }
      }
    };

    const projectRoot = this.host.projectRoot(w);
    if (projectRoot) {
      addTrees(await this.host.listTrees(w, projectRoot).catch(() => []));
    }
    const directMatch = matchLongestRoot(candidates, dir);
    if (directMatch) {
      const verified = await this.host.resolveDir(w, directMatch).catch(() => null);
      return verified?.cwd ?? directMatch;
    }

    const resolved = await this.host.resolveDir(w, dir).catch(() => null);
    if (!resolved?.cwd) return null;
    if (resolved.root) {
      addTrees(await this.host.listTrees(w, resolved.root).catch(() => []));
    }
    const matched = matchLongestRoot(candidates, resolved.cwd);
    if (matched) return matched;
    if (resolved.root && isInsideFsPath(resolved.root, resolved.cwd)) {
      const git = await this.host.gitStatus(w, resolved.root).catch(() => null);
      if (git) return resolved.root;
    }
    return null;
  }

  async listWorktrees(w: Workspace): Promise<{ cwd: string; worktrees: WorktreeEntry[] }> {
    const paths: string[] = [];
    const seen = new Set<string>();
    const add = (p: string | undefined) => {
      if (!p) return;
      const norm = normalizeFsPath(p);
      const key = comparablePath(norm);
      if (!norm || seen.has(key)) return;
      seen.add(key);
      paths.push(norm);
    };

    const projectRoot = this.host.projectRoot(w);
    const roots = new Set<string>();
    if (projectRoot) roots.add(projectRoot);
    if (w.cwd) roots.add(w.cwd);
    const listed = await Promise.all(
      [...roots].map((root) => this.host.listTrees(w, root).catch(() => [])),
    );
    for (const group of listed) {
      for (const tree of group) add(tree);
    }
    add(w.cwd);

    const entries = await Promise.all(
      paths.map(async (treePath): Promise<WorktreeEntry> => {
        const git = await this.host.gitStatus(w, treePath).catch(() => null);
        return {
          path: treePath,
          branch: git?.branch ?? null,
          dirty: git?.dirty ?? 0,
          ahead: git?.ahead ?? 0,
          behind: git?.behind ?? 0,
          current: sameFsPath(treePath, w.cwd),
        };
      }),
    );
    return { cwd: w.cwd, worktrees: entries };
  }
}
