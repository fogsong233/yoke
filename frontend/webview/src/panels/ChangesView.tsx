import { t as uiText, useLocale } from "../i18n";
import { useReadingScroll } from "./reading";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { highlightTree } from "../chat/highlight";
import { reconcile, reconcileRows } from "../state/reconcile";
import { joinPath } from "./fileResources";
import { FileIcon } from "./Icon";
import { textOffset, useSelectedLines, type PickedLines } from "./selection";

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "untracked";

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  added: number | null;
  removed: number | null;
}

// A branch's changes against its base (server/local/repo/diff.ts).
export interface Changes {
  top: string;
  branch: string | null;
  base: string | null;
  against: string;
  files: ChangedFile[];
  truncated: boolean;
}

export interface FileDiff {
  path: string;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

export interface DiffRow {
  kind: "hunk" | "context" | "add" | "del" | "note";
  old?: number;
  new?: number;
  text: string;
}

export const LETTER: Record<ChangeStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};

// Past this many rows a diff is shown plain: highlighting blocks the page.
const HIGHLIGHT_ROWS = 4000;

// A unified diff's rows, each with its line numbers on the old and the new
// side.
export function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let o = 0;
  let n = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      o = Number(hunk[1]);
      n = Number(hunk[2]);
      rows.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) rows.push({ kind: "add", new: n++, text: line.slice(1) });
    else if (line.startsWith("-")) rows.push({ kind: "del", old: o++, text: line.slice(1) });
    else if (line.startsWith("\\")) rows.push({ kind: "note", text: line.slice(2) });
    else if (line.startsWith(" ")) {
      rows.push({ kind: "context", old: o++, new: n++, text: line.slice(1) });
    }
  }
  return rows;
}

export interface ChangeDir {
  anchor: string;
  name: string;
  path: string;
  dirs: ChangeDir[];
  files: ChangedFile[];
}

// The lines a branch adds and removes, binary files aside.
export function changeTotals(files: ChangedFile[]): { added: number; removed: number } {
  return {
    added: files.reduce((s, f) => s + (f.added ?? 0), 0),
    removed: files.reduce((s, f) => s + (f.removed ?? 0), 0),
  };
}

export function mergeChanges(previous: Changes, next: Changes) {
  const files = reconcileRows(previous.files, next.files, (file) => file.path);
  return reconcile(previous, { ...next, files });
}

export function changePath(path: string) {
  const dir = path.endsWith("/");
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop() ?? "";
  return { dir, name, folders: parts, label: dir ? `${name}/` : name };
}

// The changed files as folders, folders first and each level by name; a
// folder holding nothing but one folder shows as one row ("src/sched"), as
// VS Code shows it.
export function changeTree(files: ChangedFile[], retained?: ReadonlySet<string>): ChangeDir {
  const root: ChangeDir = { name: "", path: "", anchor: "", dirs: [], files: [] };
  for (const f of files) {
    let dir = root;
    for (const name of changePath(f.path).folders) {
      const path = dir.path ? joinPath(dir.path, name) : name;
      let next = dir.dirs.find((d) => d.name === name);
      if (!next) dir.dirs.push((next = { name, path, anchor: path, dirs: [], files: [] }));
      dir = next;
    }
    dir.files.push(f);
  }
  const tidy = (d: ChangeDir): ChangeDir => {
    let dir = d;
    while (dir !== root && dir.files.length === 0 && dir.dirs.length === 1) {
      const only = dir.dirs[0];
      if (retained?.has(only.path)) break;
      dir = { ...only, anchor: d.path, name: joinPath(dir.name, only.name) };
    }
    return {
      ...dir,
      dirs: dir.dirs.map(tidy).sort((a, b) => a.name.localeCompare(b.name)),
      files: [...dir.files].sort((a, b) =>
        changePath(a.path).label.localeCompare(changePath(b.path).label),
      ),
    };
  };
  return tidy(root);
}

// A deleted sibling must not hide an existing row inside a newly compacted label.
export function useChangeTree(files: ChangedFile[], folded: ReadonlySet<string>) {
  const retained = useRef(folded);
  const tree = useMemo(() => changeTree(files, retained.current), [files]);
  const visible = new Set(folded);
  useLayoutEffect(() => {
    retained.current = visible;
  });
  return { tree, visible };
}

// Lines added and removed, "binary" when git cannot count them.
export function ChangeCount({ added, removed }: { added: number | null; removed: number | null }) {
  useLocale();
  return (
    <span className="change-count">
      {added === null ? (
        uiText("binary")
      ) : (
        <>
          {added > 0 && <span className="diff-plus">+{added}</span>}{" "}
          {removed! > 0 && <span className="diff-minus">−{removed}</span>}
        </>
      )}
    </span>
  );
}

// `closed`: the folders folded, kept by the panel while a diff is open.
export function ChangesList({
  changes,
  open,
  closed,
  toggle,
}: {
  changes: Changes;
  open: (f: ChangedFile) => void;
  closed: ReadonlySet<string>;
  toggle: (folder: string) => void;
}) {
  useLocale();
  const n = changes.files.length;
  const { tree, visible } = useChangeTree(changes.files, closed);
  const rows: ReactNode[] = [];
  const walk = (dir: ChangeDir, depth: number) => {
    for (const d of dir.dirs) {
      visible.add(d.anchor);
      const shut = closed.has(d.anchor);
      rows.push(
        <button
          key={d.anchor}
          className="dir-entry change-folder"
          style={{ "--depth": depth } as CSSProperties}
          title={d.path}
          aria-expanded={!shut}
          onClick={() => toggle(d.anchor)}
        >
          <span className={`bn-caret${shut ? "" : " open"}`} aria-hidden="true">
            ›
          </span>
          <FileIcon name={d.name.slice(d.name.lastIndexOf("/") + 1)} dir />
          <span className="dir-entry-name">{d.name}</span>
        </button>,
      );
      if (!shut) walk(d, depth + 1);
    }
    for (const f of dir.files) {
      const path = changePath(f.path);
      rows.push(
        <button
          key={f.path}
          className="dir-entry change-entry"
          style={{ "--depth": depth } as CSSProperties}
          title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
          onClick={() => open(f)}
        >
          <span className={`change-status cs-${f.status}`} title={f.status}>
            {LETTER[f.status]}
          </span>
          <FileIcon name={path.name} dir={path.dir} />
          <span className="dir-entry-name">{path.label}</span>
          <ChangeCount added={f.added} removed={f.removed} />
        </button>,
      );
    }
  };
  walk(tree, 0);
  return (
    <div className="dir-view changes">
      <div className="changes-head">
        {changes.base ? (
          <>
            {uiText("against") + " "}
            <span className="changes-base">{changes.base}</span>
          </>
        ) : (
          uiText("notCommitted")
        )}
        {" · "}
        {n} {n === 1 ? uiText("file") : uiText("files")}
      </div>
      {rows}
      {n === 0 && <div className="file-note">{uiText("noChanges")}</div>}
      {changes.truncated && <div className="file-note">{uiText("onlyTheFirstFilesAreListed")}</div>}
    </div>
  );
}

// Rows of a diff picked out to ask about: as a diff, numbered by the new
// side (the old one when they only remove).
export function pickRows(rows: DiffRow[]): PickedLines | null {
  const lines = rows.filter((r) => r.kind !== "note");
  const side = lines.some((r) => r.new !== undefined) ? "new" : "old";
  const numbers = lines.flatMap((r) => r[side] ?? []);
  if (numbers.length === 0) return null;
  const sign: Record<DiffRow["kind"], string> = {
    add: "+",
    del: "-",
    context: " ",
    hunk: "",
    note: "",
  };
  return {
    from: numbers[0],
    to: numbers.at(-1)!,
    text: lines.map((r) => `${sign[r.kind]}${r.text}`).join("\n"),
  };
}

function highlighted(lang: string, text: string): ReactNode {
  const tree = highlightTree(lang, text);
  // Its typings name the global JSX namespace React 19 no longer has.
  return tree ? (toJsxRuntime(tree, { Fragment, jsx, jsxs }) as ReactNode) : text;
}

type SplitRow = { full: number } | { left?: number; right?: number };

function splitDiffRows(rows: DiffRow[]): SplitRow[] {
  const pairs: SplitRow[] = [];
  let deletions: number[] = [];
  let additions: number[] = [];
  function flush() {
    for (let i = 0; i < Math.max(deletions.length, additions.length); i++)
      pairs.push({ left: deletions[i], right: additions[i] });
    deletions = [];
    additions = [];
  }
  rows.forEach((row, i) => {
    if (row.kind === "del") deletions.push(i);
    else if (row.kind === "add") additions.push(i);
    else {
      flush();
      pairs.push(row.kind === "context" ? { left: i, right: i } : { full: i });
    }
  });
  flush();
  return pairs;
}

// A file's diff, line by line with both line numbers, never wrapped: a line
// wider than the panel scrolls sideways, the numbers stay in view.
export function DiffView({
  diff,
  lang,
  onPick,
  split = false,
}: {
  diff: FileDiff;
  lang: string | null;
  onPick?: (lines: PickedLines | null) => void;
  split?: boolean;
}) {
  useLocale();
  const rows = useMemo(() => parseDiff(diff.diff), [diff.diff]);
  const scroller = useRef<HTMLDivElement>(null);
  useReadingScroll(scroller, split ? "split" : "unified");
  const inner = useRef<HTMLDivElement>(null);
  const read = useCallback(
    (range: Range) => {
      const el = inner.current;
      if (!el) return null;
      const rowAt = (end: "start" | "end") => {
        const node = end === "start" ? range.startContainer : range.endContainer;
        const row = (node instanceof Element ? node : node.parentElement)?.closest(".diff-row");
        if (row && el.contains(row)) return Number((row as HTMLElement).dataset.row);
        return textOffset(el, range, end) === 0 ? 0 : rows.length - 1;
      };
      let first = rowAt("start");
      let last = rowAt("end");
      // Starting at the very end of a row's code, or ending at the very start
      // of it (the gutter's numbers are not part of the selection), leaves
      // that row out.
      const code = (i: number) => el.children[i].querySelector(".diff-code") ?? el.children[i];
      const width = code(first).textContent?.length ?? 0;
      if (last > first && width > 0 && textOffset(code(first), range, "start") === width) first++;
      if (last > first && textOffset(code(last), range, "end") === 0) last--;
      return pickRows(rows.slice(first, last + 1));
    },
    [rows],
  );
  useSelectedLines(inner, read, onPick);
  const light = lang && rows.length <= HIGHLIGHT_ROWS ? lang : null;
  const code = useMemo(
    () => rows.map((r) => (light && r.kind !== "hunk" ? highlighted(light, r.text) : r.text)),
    [rows, light],
  );
  // The number columns as wide as the largest number.
  const digits = String(rows.reduce((m, r) => Math.max(m, r.old ?? 0, r.new ?? 0), 0)).length;
  if (diff.binary) return <div className="file-note">{uiText("binaryFileChanged")}</div>;
  if (rows.length === 0) return <div className="file-note">{uiText("noChangesInItsText")}</div>;
  if (split) {
    function cell(index: number | undefined, position: "old" | "new") {
      const row = index === undefined ? undefined : rows[index];
      return (
        <div className={`split-diff-cell diff-${row?.kind ?? "empty"}`}>
          <span className="diff-num" aria-hidden="true">
            {row?.[position] ?? ""}
          </span>
          <span className="diff-code">{index === undefined ? "" : code[index]}</span>
        </div>
      );
    }
    return (
      <div
        ref={scroller}
        className="diff-view split-diff"
        role="region"
        aria-label={uiText("splitDiff")}
      >
        <div
          className="split-diff-grid hljs"
          style={{ "--diff-digits": `${digits}ch` } as CSSProperties}
        >
          {splitDiffRows(rows).map((pair, i) => (
            <div className="split-diff-row" key={i}>
              {"full" in pair ? (
                <div className={`split-diff-full diff-${rows[pair.full].kind}`}>
                  {rows[pair.full].text}
                </div>
              ) : (
                <>
                  {cell(pair.left, "old")}
                  {cell(pair.right, "new")}
                </>
              )}
            </div>
          ))}
        </div>
        {diff.truncated && <div className="file-note">{uiText("onlyTheFirstPartOfTheDiff")}</div>}
      </div>
    );
  }
  return (
    <div ref={scroller} className="diff-view">
      <div
        className="diff-inner hljs"
        ref={inner}
        style={{ "--diff-digits": `${digits}ch` } as CSSProperties}
      >
        {rows.map((r, i) =>
          r.kind === "hunk" || r.kind === "note" ? (
            <div key={i} className={`diff-row diff-${r.kind}`} data-row={i}>
              <span className="diff-gutter" />
              <span className="diff-code">{r.text}</span>
            </div>
          ) : (
            <div key={i} className={`diff-row diff-${r.kind}`} data-row={i}>
              <span className="diff-gutter">
                <span className="diff-num">{r.old ?? ""}</span>
                <span className="diff-num">{r.new ?? ""}</span>
                <span className="diff-sign">
                  {r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}
                </span>
              </span>
              <span className="diff-code">{code[i]}</span>
            </div>
          ),
        )}
      </div>
      {diff.truncated && <div className="file-note">{uiText("onlyTheFirstPartOfTheDiff")}</div>}
    </div>
  );
}
