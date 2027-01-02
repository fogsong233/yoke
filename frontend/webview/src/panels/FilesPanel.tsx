import { useDisplay } from "../ui/colorMode";
import { lineHeight } from "../ui/appearance";
import { t as uiText, useLocale } from "../i18n";
import { useReadingScroll } from "./reading";
import {
  Suspense,
  lazy,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { highlightTree } from "../chat/highlight";
import { copyText } from "../chat/clipboard";
import { MdBlock } from "../chat/markdown";
import { FileOpenContext, fileTarget, linkFileRef, type FileRef } from "../chat/fileRef";
import { DRIVE, folderPath } from "../core/file-path";
import type { ShareTarget } from "yoke-wire/protocol/shares";
import { fileQuery, resolveFileTarget, type FileRoot } from "../core/file-target";
import { formatSize, utf8Length } from "../format";
import { FileIcon, Icon } from "./Icon";
import { fileUrl, gitUrl, joinPath, useResource } from "./fileResources";
import { PDF_RAW_LIMIT, RAW_LIMIT } from "yoke-wire/protocol/files";
import { normalizePdfDocKey } from "yoke-wire/protocol/pdf-study";
import { DownloadAction, FileTransfer } from "../transfer/FileTransfer";
import { saveBlob } from "../transfer/file-transfer";
import { HtmlPreview, isHtmlPath, isRelativePreviewRef } from "./htmlPreview";
import {
  ChangeCount,
  ChangesList,
  mergeChanges,
  changeTotals,
  DiffView,
  type ChangedFile,
  type Changes,
  type FileDiff,
} from "./ChangesView";
import { pickLines, textOffset, useSelectedLines, type PickedLines } from "./selection";
import { useScrollEdges } from "../ui/scrollEdges";

// Lines picked out of a file or a diff, to ask about in the chat.
export interface CodeQuote extends PickedLines {
  path: string;
  lang: string | null;
  source?: string;
}

interface DirEntry {
  name: string;
  dir: boolean;
  size: number;
}

// `ref`: a note's notes/... path, its notes/... links being the project's.
export type FileView = (
  | { kind: "dir"; path: string; entries: DirEntry[]; truncated: boolean }
  | { kind: "text"; path: string; size: number; content: string; truncated: boolean }
  | { kind: "image" | "binary"; path: string; size: number }
) & { ref?: string };

// Fixed so the line gutter, the code and the target-line band stay aligned.

// Highlighting a huge file blocks the main thread; beyond this it is plain.
const HIGHLIGHT_LIMIT = 300_000;

const LANG_BY_EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonl: "json",
  md: "markdown",
  c: "c",
  h: "cpp",
  hh: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  cs: "csharp",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  lua: "lua",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  yaml: "yaml",
  yml: "yaml",
  css: "css",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  diff: "diff",
  patch: "diff",
};

export function languageFor(path: string): string | null {
  const name = path.split("/").pop() ?? "";
  if (/^(GNU)?makefile$/i.test(name)) return "makefile";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return LANG_BY_EXT[ext] ?? null;
}

function parentOf(path: string): string {
  if (DRIVE.test(path)) path = path.replaceAll("\\", "/");
  const trimmed = path.replace(/\/+$/, "");
  // Not yet resolved by the server (still loading, or failed).
  if (DRIVE.test(path) && trimmed.lastIndexOf("/") <= 2) return path.slice(0, 3);
  if (!trimmed.startsWith("/") && !DRIVE.test(path))
    return trimmed === "." ? ".." : `${trimmed}/..`;
  const cut = trimmed.lastIndexOf("/");
  return cut <= 0 ? "/" : trimmed.slice(0, cut);
}

// Within a root, the path from it: after the root picker, or after the
// root's own name when there is no picker.
function shownPath(path: string, root: FileRoot | undefined, picker: boolean): string {
  if (!root) return path;
  const rest = folderPath(path).slice(root.path.length).replace(/^\//, "");
  if (picker) return rest || "/";
  const name = folderPath(root.path).split("/").filter(Boolean).pop() ?? root.path;
  return rest ? `${name}/${rest}` : name;
}

// A reference found inside a previewed file, relative to that file's folder.
function resolveFrom(dir: string, ref: string): string {
  if (DRIVE.test(ref) || ref.startsWith("/") || ref.startsWith("~")) return ref;
  const root = DRIVE.test(dir) ? dir.slice(0, 3) : "/";
  const parts = dir.slice(root.length).split("/").filter(Boolean);
  for (const seg of ref.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return root + parts.join("/");
}

export function ImagePreview({ src, path }: { src: string; path: string }) {
  useLocale();
  const [failed, setFailed] = useState(false);
  const [actual, setActual] = useState(false);
  const [dims, setDims] = useState<{ width: number; height: number }>();
  return failed ? (
    <div className="file-note file-error" role="alert">
      {uiText("imageUnavailableTryDownloadingTheFile")}
    </div>
  ) : (
    <div className="file-image-view">
      <div className="file-image-bar">
        {dims && (
          <span className="file-image-dims">
            {dims.width} × {dims.height}
          </span>
        )}
        <button
          type="button"
          className="fp-btn"
          aria-pressed={actual}
          title={actual ? uiText("fitImageToPane") : uiText("viewAt11ActualSize")}
          onClick={() => setActual((v) => !v)}
        >
          {actual ? uiText("fit") : "1:1"}
        </button>
      </div>
      <div className="file-image" data-zoom={actual ? "actual" : "fit"}>
        <img
          src={src}
          alt={path}
          title={actual ? uiText("clickToFitToPane") : uiText("clickToViewAt11Actual")}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setDims({ width: img.naturalWidth, height: img.naturalHeight });
            }
          }}
          onClick={() => setActual((v) => !v)}
          onError={() => setFailed(true)}
        />
      </div>
    </div>
  );
}

export function CodeView({
  content,
  lang,
  target,
  onPick,
  exactSelection = false,
  wrap = false,
}: {
  content: string;
  lang: string | null;
  target: FileRef;
  onPick?: (lines: PickedLines | null) => void;
  exactSelection?: boolean;
  wrap?: boolean;
}) {
  const rowHeight = lineHeight(useDisplay().fonts.code);
  const lines = useMemo(() => {
    const n = content.split("\n").length;
    return content.endsWith("\n") ? n - 1 : n;
  }, [content]);
  const body = useMemo((): ReactNode => {
    if (!lang || content.length > HIGHLIGHT_LIMIT) return content;
    const tree = highlightTree(lang, content);
    // Its typings name the global JSX namespace React 19 no longer has.
    return tree ? (toJsxRuntime(tree, { Fragment, jsx, jsxs }) as ReactNode) : content;
  }, [content, lang]);
  const scroller = useRef<HTMLDivElement>(null);
  useScrollEdges(scroller, body);
  const position = useRef<{ line?: number; height: number }>(undefined);
  useLayoutEffect(() => {
    const previous = position.current;
    position.current = { line: target.line, height: rowHeight };
    const node = scroller.current;
    if (!node) return;
    if (previous && target.line === previous.line) {
      node.scrollTop = Math.round((node.scrollTop * rowHeight) / previous.height);
    } else if (target.line) {
      node.scrollTop = Math.max(0, (target.line - 4) * rowHeight);
    }
  }, [target.line, rowHeight]);
  useReadingScroll(scroller, "source");
  const gutter = useMemo(() => Array.from({ length: lines }, (_, i) => i + 1).join("\n"), [lines]);
  const text = useRef<HTMLPreElement>(null);
  const read = useCallback(
    (range: Range) => {
      const pre = text.current;
      if (!pre) return null;
      const start = textOffset(pre, range, "start");
      const end = textOffset(pre, range, "end");
      const lines = pickLines(content, start, end);
      if (!exactSelection || !lines) return lines;
      const selected = content.slice(start, end);
      return selected.trim() ? { ...lines, text: selected } : null;
    },
    [content, exactSelection],
  );
  useSelectedLines(text, read, onPick);
  return (
    <div className="code-overflow" data-wrap={wrap}>
      <div className="code-view" ref={scroller}>
        <div className="code-view-inner">
          {target.line && (
            <div
              className="code-mark"
              style={{
                top: (target.line - 1) * rowHeight,
                height: ((target.endLine ?? target.line) - target.line + 1) * rowHeight,
              }}
            />
          )}
          <div className="code-gutter" aria-hidden="true">
            {gutter}
          </div>
          <pre className="code-text hljs" ref={text}>
            <code>{body}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}

function DirView({
  view,
  open,
}: {
  view: Extract<FileView, { kind: "dir" }>;
  open: (p: string) => void;
}) {
  useLocale();
  return (
    <div className="dir-view">
      {view.entries.map((e) => (
        <button
          key={e.name}
          className={`dir-entry${e.dir ? " is-dir" : ""}`}
          onClick={() => open(joinPath(view.path, e.name))}
        >
          <FileIcon name={e.name} dir={e.dir} />
          <span className="dir-entry-name">
            {e.name}
            {e.dir && <span className="dir-slash">/</span>}
          </span>
          {!e.dir && <span className="dir-entry-size">{formatSize(e.size)}</span>}
        </button>
      ))}
      {view.entries.length === 0 && <div className="file-note">{uiText("emptyFolder")}</div>}
      {view.truncated && <div className="file-note">{uiText("onlyTheFirstEntriesAreListed")}</div>}
    </div>
  );
}

// Preview of a file or folder, in the Files panel: code with line
// numbers (jumping to the referenced line), rendered markdown, images,
// folder listings; and the branch's changes against its base, file by
// file. Lines selected in a file or a diff can be asked about in the chat.
// Relative paths resolve against `wsId`'s folder; the parent remounts it
// (a new key) for each file opened from the chat.
type WorkspaceFiles = {
  wsId: string;
  hostId?: string;
  target: FileRef;
  roots: FileRoot[];
  onAsk?: (quote: CodeQuote) => void;
  // Each path the reader opens within the panel.
  onOpen?: (ref: FileRef, wsId: string) => void;
  // Only the changes of `target`'s folder, a changed file opened elsewhere.
  changesOnly?: boolean;
  openFile?: (path: string) => void;
};

const LazyPdfReader = lazy(() =>
  import("./PdfReader").then((module) => ({ default: module.PdfReader })),
);

export function FilesPanel(
  props:
    WorkspaceFiles | { device: ShareTarget; initialPath?: string; onAsk?: WorkspaceFiles["onAsk"] },
) {
  if ("device" in props)
    return (
      <FileBrowser
        key={fileQuery(props.device)}
        wsId={props.device}
        target={{ path: props.initialPath ?? "." }}
        roots={[]}
        hostId={props.device.device}
        onAsk={props.onAsk}
      />
    );
  return <FileBrowser {...props} />;
}

function FileBrowser({
  wsId,
  hostId,
  target,
  roots,
  onAsk,
  onOpen,
  changesOnly,
  openFile,
}: Omit<WorkspaceFiles, "wsId"> & { wsId: string | ShareTarget }) {
  useLocale();
  const shared = typeof wsId !== "string";
  const pinned = shared && !!wsId.revision;
  const location = fileQuery(wsId);
  const [ref, setRef] = useState(target);
  const [revision, refresh] = useState(0);
  // A line to show is a line of the source, not of the rendered page.
  const [source, setSource] = useState(!!target.line);
  const [copied, setCopied] = useState(false);
  // The branch's changes, and the one whose diff is shown.
  const [changesOn, setChangesOn] = useState(!!changesOnly);
  const [changed, setChanged] = useState<ChangedFile | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (folder: string) =>
    setFolded((c) => {
      const next = new Set(c);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  const [picked, setPicked] = useState<PickedLines | null>(null);
  const pick = onAsk && setPicked;
  const askButton = (path: string, lang: string | null) =>
    onAsk &&
    picked && (
      <button
        className="fp-btn fp-ask"
        title={
          shared ? uiText("addOnlyTheSelectedTextToYour") : uiText("askAboutTheseLinesInTheChat")
        }
        // Keeps the selection: the click reads it.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onAsk({ ...picked, path, lang });
          document.getSelection()?.removeAllRanges();
        }}
      >
        {shared ? uiText("addToDraft") : uiText("ask")}
        {" " + uiText("l")}
        {picked.from}
        {picked.to > picked.from && uiText("parameter2", { arg1: picked.to })}
      </button>
    );

  const load = useResource<FileView>(
    changesOnly ? undefined : fileUrl(location, ref.path),
    revision,
  );
  const view = load && "value" in load ? load.value : null;
  const path = view?.path ?? (load && "error" in load && load.path ? load.path : ref.path);
  const raw = fileUrl(location, path, true);
  const parent = shared ? path.split("/").slice(0, -1).join("/") || "." : parentOf(path);
  const isMarkdown = view?.kind === "text" && languageFor(path) === "markdown";
  const isHtml = view?.kind === "text" && isHtmlPath(path);
  const previewable = isMarkdown || isHtml;
  const go = (next: FileRef, owner = wsId) => {
    setSource(!!next.line);
    setRef(next);
    if (typeof owner === "string") onOpen?.(next, owner);
  };
  const open = (p: string) => go({ path: shared && p.startsWith("./") ? p.slice(2) : p });
  // A note reads paths as the board does: notes/... in the project's notes,
  // ./ and ../ from the note, the rest from the session's folder.
  const noteRef = (p: string): string => {
    const notes = path.slice(0, path.length - view!.ref!.length + "notes".length);
    if (/^notes(\/|$)/.test(p)) return notes + p.slice("notes".length);
    return /^\.\.?\//.test(p) ? resolveFrom(parentOf(path), p) : p;
  };
  const openRef = (r: string) => {
    const parsed = fileTarget(r);
    if (shared) {
      if (DRIVE.test(parsed.path) || parsed.path.startsWith("/") || parsed.path.startsWith("~"))
        return;
      const local = resolveFrom(parent === "." ? "/" : "/" + parent, parsed.path).slice(1);
      return go({ ...parsed, path: local || "." });
    }
    go({
      ...parsed,
      path: view?.ref ? noteRef(parsed.path) : resolveFrom(parentOf(path), parsed.path),
    });
  };
  const selection = shared
    ? { root: undefined, dir: ".", ws: wsId, path, canUpload: false }
    : resolveFileTarget({ path, roots, hostId, wsId });
  const { root, dir } = selection;
  const name = path.replaceAll("\\", "/").split("/").at(-1)!;
  const changes = useResource<Changes>(changesOn ? gitUrl(location, dir) : undefined, revision, {
    merge: mergeChanges,
  });
  const data = changes && "value" in changes ? changes.value : undefined;
  const top = data?.top ?? dir;
  const params = new URLSearchParams(location);
  if (changed && data) {
    params.set("dir", dir);
    params.set("path", changed.path);
    params.set("against", data.against);
    if (changed.oldPath) params.set("old", changed.oldPath);
    if (changed.status === "untracked") params.set("untracked", "1");
  }
  const diff = useResource<FileDiff>(
    changed && data ? `api/diff/file?${params.toString()}` : undefined,
    revision,
  );

  const resolveHtmlAsset = (rawRef: string, fromPath?: string) => {
    if (!isRelativePreviewRef(rawRef)) return null;
    const stripped = rawRef.trim().replace(/[?#].*$/, "");
    if (!stripped) return null;
    let decoded = stripped;
    try {
      decoded = decodeURIComponent(stripped);
    } catch {
      // Keep literal percent signs when unescaped.
    }
    const clean = folderPath(decoded);
    if (!clean || clean.startsWith("/") || DRIVE.test(clean) || clean.startsWith("~")) return null;
    let resolved = parentOf(fromPath ?? path);
    for (const part of clean.split("/")) {
      if (part === "..") {
        const up = parentOf(resolved);
        if (shared && (up === resolved || up === ".." || up.startsWith("../"))) return null;
        resolved = up;
      } else if (part && part !== ".") {
        resolved = joinPath(resolved, part);
      }
    }
    if (!resolved || resolved === ".") return null;
    return { path: resolved, url: fileUrl(location, resolved, true) };
  };

  if (changesOn) {
    const shown = changed ? joinPath(top, changed.path) : top;
    return (
      <div className="files-panel">
        <div className="fp-bar">
          {(changed || !changesOnly) && (
            <button
              className="fp-btn fp-up"
              title={changed ? uiText("allChanges") : uiText("files2")}
              onClick={() => (changed ? setChanged(null) : setChangesOn(false))}
            >
              <Icon name="up" />
            </button>
          )}
          <span className="fp-path" title={shown}>
            <bdi>
              {changed ? changed.path : changesOnly ? (root?.label ?? top) : uiText("changes")}
            </bdi>
          </span>
          {changed ? (
            <ChangeCount added={changed.added} removed={changed.removed} />
          ) : (
            data && <ChangeCount {...changeTotals(data.files)} />
          )}
          {changed && changed.status !== "deleted" && (
            <button
              className="fp-btn"
              title={uiText("openTheFile")}
              onClick={() => {
                if (changesOnly) return openFile?.(shown);
                setChangesOn(false);
                setChanged(null);
                open(shown);
              }}
            >
              {uiText("open")}
            </button>
          )}
          {!changesOnly && (
            <button
              className="fp-btn fp-toggle on"
              title={uiText("backToTheFiles")}
              aria-pressed="true"
              onClick={() => {
                setChangesOn(false);
                setChanged(null);
              }}
            >
              <Icon name="changes" />
            </button>
          )}
        </div>
        <div className="fp-body">
          {!changed && !changes && <div className="file-note">{uiText("loading")}</div>}
          {changes && "error" in changes && (
            <div className="file-note file-error">{changes.error}</div>
          )}
          {!changed && data && (
            <ChangesList changes={data} open={setChanged} closed={folded} toggle={fold} />
          )}
          {changed && data && !diff && <div className="file-note">{uiText("loading")}</div>}
          {changed && diff && "error" in diff && (
            <div className="file-note file-error">{diff.error}</div>
          )}
          {changed && diff && "value" in diff && (
            <DiffView diff={diff.value} lang={languageFor(changed.path)} onPick={pick} />
          )}
        </div>
        {changed && askButton(shown, "diff")}
      </div>
    );
  }

  return (
    <div className="files-panel">
      <div className="fp-bar">
        <button
          className="fp-btn fp-up"
          title={uiText("parentFolder")}
          disabled={pinned || (shared && path === ".")}
          onClick={() => open(parent)}
        >
          <Icon name="up" />
        </button>
        {roots.length > 1 && (
          <select
            className="fp-roots"
            aria-label={uiText("folder")}
            value={root?.wsId ?? root?.path ?? ""}
            onChange={(e) => {
              const selected = roots.find((r) => (r.wsId ?? r.path) === e.target.value);
              if (selected) go({ path: selected.path }, selected.wsId);
            }}
          >
            {!root && <option value="">{uiText("elsewhere")}</option>}
            {roots.map((r) => (
              <option key={r.wsId ?? r.path} value={r.wsId ?? r.path}>
                {r.label}
              </option>
            ))}
          </select>
        )}
        <span className="fp-path" title={path}>
          <bdi>{shownPath(path, root, roots.length > 1)}</bdi>
        </span>
        {previewable && (
          <button className="fp-btn" onClick={() => setSource((v) => !v)}>
            {source ? uiText("preview") : uiText("source")}
          </button>
        )}
        <button
          className="fp-btn"
          title={uiText("copyPath")}
          onClick={() => {
            void copyText(path).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? uiText("copied") : uiText("copy")}
        </button>
        {view && view.kind === "text" && view.path === view.ref && !view.truncated ? (
          <DownloadAction onClick={() => saveBlob([view.content], name)} />
        ) : view && (selection.canUpload || view.kind !== "dir") ? (
          <FileTransfer
            key={JSON.stringify([wsId, root?.wsId, path])}
            ws={selection.ws}
            hostId={hostId}
            path={selection.path}
            download={view.kind === "dir" ? undefined : { size: view.size, raw }}
            refresh={() => refresh((n) => n + 1)}
          />
        ) : null}
        {!shared && (
          <button
            className="fp-btn fp-toggle"
            title={uiText("changesAgainstTheBaseBranch")}
            aria-pressed="false"
            onClick={() => setChangesOn(true)}
          >
            <Icon name="changes" />
          </button>
        )}
      </div>
      <div className="fp-body">
        {!load && <div className="file-note">{uiText("loading")}</div>}
        {load && "error" in load && (
          <div className="file-missing">
            <div className="file-note file-error">{load.error}</div>
            {load.candidates && load.candidates.length > 0 && (
              <div className="file-candidates">
                <div className="file-note">{uiText("matchingFiles")}</div>
                {load.candidates.map((candidate) => (
                  <button
                    key={candidate}
                    type="button"
                    className="yoke-file-row"
                    onClick={() => open(candidate)}
                  >
                    <FileIcon name={candidate.split("/").at(-1) ?? candidate} dir={false} />
                    <bdi>{candidate}</bdi>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {view?.kind === "dir" && <DirView view={view} open={open} />}
        {view?.kind === "text" &&
          !(/\.pdf$/i.test(path) && view.content.slice(0, 1024).includes("%PDF-")) &&
          (isHtml && !source ? (
            <HtmlPreview
              content={view.content}
              truncated={view.truncated}
              size={view.size}
              rawUrl={raw}
              title={name}
              resolveAsset={resolveHtmlAsset}
              onOpenLink={
                pinned
                  ? undefined
                  : (href) => {
                      const linked = linkFileRef(href);
                      if (linked) openRef(linked);
                    }
              }
              onShowSource={() => setSource(true)}
            />
          ) : isMarkdown && !source ? (
            <div className="file-markdown message-content">
              <FileOpenContext.Provider value={pinned ? null : openRef}>
                <MdBlock>{view.content}</MdBlock>
              </FileOpenContext.Provider>
            </div>
          ) : (
            <CodeView
              content={view.content}
              lang={languageFor(path)}
              target={ref}
              onPick={pick}
              exactSelection={shared}
            />
          ))}
        {view?.kind === "text" &&
          !(/\.pdf$/i.test(path) && view.content.slice(0, 1024).includes("%PDF-")) &&
          view.truncated &&
          (!isHtml || source) && (
            <div className="file-note">
              {uiText("showingTheFirst") + " "}
              {formatSize(utf8Length(view.content))}
              {" " + uiText("of") + " "}
              {formatSize(view.size)}.
            </div>
          )}
        {view?.kind === "image" &&
          (view.size < RAW_LIMIT ? (
            <ImagePreview key={raw} src={raw} path={path} />
          ) : (
            <div className="file-note">
              {uiText("image") + " "}
              {formatSize(view.size)}
              {" " + uiText("downloadToView")}
            </div>
          ))}
        {view &&
          /\.pdf$/i.test(path) &&
          (view.kind === "binary" ||
            (view.kind === "text" && view.content.slice(0, 1024).includes("%PDF-"))) &&
          (view.size <= PDF_RAW_LIMIT ? (
            <Suspense fallback={<div className="file-note">{uiText("pdfLoading")}</div>}>
              <LazyPdfReader
                key={normalizePdfDocKey({
                  scope: typeof wsId === "string" ? wsId : `share:${wsId.device}:${wsId.share}`,
                  path,
                })}
                src={raw}
                docKey={normalizePdfDocKey({
                  scope: typeof wsId === "string" ? wsId : `share:${wsId.device}:${wsId.share}`,
                  path,
                })}
                path={path}
                title={name}
                targetPage={ref.line}
              />
            </Suspense>
          ) : (
            <div className="file-note">
              {uiText("pdf") + " "}
              {formatSize(view.size)}
              {" " + uiText("downloadToView")}
            </div>
          ))}
        {view?.kind === "binary" && !/\.pdf$/i.test(path) && (
          <div className="file-note">
            {uiText("binaryFile") + " "}
            {formatSize(view.size)}
          </div>
        )}
      </div>
      {view?.kind === "text" && askButton(path, languageFor(path))}
    </div>
  );
}
