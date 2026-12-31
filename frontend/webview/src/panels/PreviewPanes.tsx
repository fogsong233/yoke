import { t as uiText, useLocale } from "../i18n";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { ShareTarget } from "yoke-wire/protocol/shares";
import { RAW_LIMIT } from "yoke-wire/protocol/files";
import { copyText } from "../chat/clipboard";
import { FileOpenContext, fileTarget, linkFileRef, type FileRef } from "../chat/fileRef";
import { MdBlock, ProsePathContext } from "../chat/markdown";
import { deviceLabel } from "../core/device-label";
import { DRIVE, folderPath } from "../core/file-path";
import { useTransient } from "../core/navigation";
import { formatSize, utf8Length } from "../format";
import {
  DiffView,
  parseDiff,
  pickRows,
  type ChangedFile,
  type ChangeStatus,
  type Changes,
  type FileDiff,
} from "../panels/ChangesView";
import {
  CodeView,
  ImagePreview,
  languageFor,
  type CodeQuote,
  type FileView,
} from "../panels/FilesPanel";
import { DownloadAction, FileTransfer } from "../transfer/FileTransfer";
import { saveBlob } from "../transfer/file-transfer";
import { fileQuery, resolveFileTarget, type FileRoot } from "../core/file-target";
import {
  HtmlPreview,
  isHtmlPath,
  isRelativePreviewRef,
  type PreviewAssetResolver,
} from "../panels/htmlPreview";
import { FileIcon, Icon as TreeIcon } from "../panels/Icon";
import {
  fileUrl,
  gitUrl,
  joinPath,
  usePreviewResource,
  useResource,
  type TreeRevision,
} from "./fileResources";
import { ReadingContext, useReadingScroll } from "./reading";
import type { PickedLines } from "../panels/selection";
import { AgentTasks, hasWork, type TaskActions } from "../panels/SessionTasks";
import type { HostInfo, Workspace } from "../state/useServer";
import { DeviceSurfaces, useAndroidDevices } from "../surface/DeviceSurfaces";
import { Icon } from "../ui/icons";

const SOURCE_LINE_HEIGHT = 18;
const NO_ROOTS: FileRoot[] = [];
type Quote = (quote: CodeQuote) => void;
type Folder = Extract<FileView, { kind: "dir" }>;

function workspacePath(cwd: string, value: string) {
  const path = folderPath(value);
  if (path.startsWith("/") || DRIVE.test(path) || path === "~" || path.startsWith("~/"))
    return path;
  const base = folderPath(cwd || ".");
  if (!path || path === ".") return base;
  if (path === ".." || path.startsWith("../") || path.startsWith("./")) {
    const pieces = path.split("/");
    let parent = base;
    while (pieces[0] === ".." || pieces[0] === ".") {
      if (pieces.shift() === "..") parent = parentPath(parent, false);
    }
    return pieces.length ? folderPath(joinPath(parent, pieces.join("/"))) : parent;
  }
  return folderPath(joinPath(base, path));
}

function parentPath(value: string, shared: boolean) {
  const path = folderPath(value).replace(/\/+$/, "");
  const sep = path.lastIndexOf("/");
  if (shared) return sep < 0 ? "." : path.slice(0, sep);
  if (DRIVE.test(value) && sep <= 2) return folderPath(value).slice(0, 3);
  if (/^\/\/[^/]+\/[^/]+$/.test(path)) return path;
  if (value.startsWith("/")) return sep <= 0 ? "/" : path.slice(0, sep);
  return sep < 0 ? "." : path.slice(0, sep);
}

function relativeTo(root: string, path: string) {
  const base = folderPath(root).replace(/\/+$/, "");
  const full = folderPath(path).replace(/\/+$/, "");
  if (base === full) return "";
  if (base === "." && !full.startsWith("/") && !DRIVE.test(full)) return full;
  return full.startsWith(base + "/") ? full.slice(base.length + 1) : undefined;
}

function nameOf(path: string) {
  return folderPath(path).split("/").filter(Boolean).at(-1) ?? path;
}

function DockIcon({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="yoke-dock-icon"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

function RootPicker({
  roots,
  selected,
  onSelect,
}: {
  roots: FileRoot[];
  selected?: FileRoot;
  onSelect: (root: FileRoot) => void;
}) {
  useLocale();
  if (roots.length < 2) return null;
  return (
    <select
      className="yoke-dock-roots"
      aria-label={uiText("folder")}
      value={selected?.wsId ?? selected?.path ?? ""}
      onChange={(event) => {
        const folder = roots.find((root) => (root.wsId ?? root.path) === event.currentTarget.value);
        if (folder) onSelect(folder);
      }}
    >
      {!selected && (
        <option value="" disabled>
          {uiText("elsewhere")}
        </option>
      )}
      {roots.map((root) => (
        <option key={root.wsId ?? root.path} value={root.wsId ?? root.path}>
          {root.label}
        </option>
      ))}
    </select>
  );
}

export function FileExplorer({
  owner,
  hostId,
  cwd = ".",
  git,
  revision: externalRevision,
  roots = NO_ROOTS,
  target,
  sequence,
  onOpen,
  onAsk,
  onNotify,
  previewOnly = false,
}: {
  owner: string | ShareTarget;
  hostId: string;
  cwd?: string;
  git?: Workspace["git"];
  revision?: TreeRevision;
  roots?: FileRoot[];
  target: FileRef;
  sequence?: string;
  onOpen: (ref: FileRef, owner?: string) => void;
  onAsk?: Quote;
  onNotify: (message: string) => void;
  previewOnly?: boolean;
}) {
  useLocale();
  const shared = typeof owner !== "string";
  const query = fileQuery(owner);
  const [uploads, refresh] = useState(0);
  const revision = useMemo(
    () => ({ externalRevision, uploads, dirty: git?.dirty }),
    [externalRevision, uploads, git?.dirty],
  );
  const reading = useContext(ReadingContext);
  const { result, verified, retry } = usePreviewResource<FileView>(
    fileUrl(query, target.path),
    revision,
    reading?.file,
  );
  const view = result && "value" in result ? result.value : undefined;
  const resolved =
    view?.path ?? (result && "error" in result && result.path ? result.path : target.path);
  const path =
    shared || (view?.ref && view.path === view.ref)
      ? folderPath(resolved)
      : workspacePath(cwd, resolved);
  const parent = parentPath(path, shared);
  const selection = shared ? undefined : resolveFileTarget({ path, roots, hostId, wsId: owner });
  const base = folderPath(
    selection?.root?.path ??
      (shared || relativeTo(cwd, path) !== undefined || !view
        ? cwd
        : view.kind === "dir"
          ? path
          : parent),
  );
  const dir = view?.kind === "dir";
  const isPdf =
    !!view &&
    /\.pdf$/i.test(path) &&
    (view.kind === "binary" ||
      (view.kind === "text" && view.content.slice(0, 1024).includes("%PDF-")));
  const rawPdfUrl = isPdf && view.size < RAW_LIMIT ? fileUrl(query, path, true) : undefined;
  const canGoUp = path !== parent && (!shared || path !== ".");
  const treePath = relativeTo(base, path) !== undefined ? path : base;
  const changes = useResource<Changes>(
    git && !previewOnly ? gitUrl(query, selection?.dir ?? cwd) : undefined,
    revision,
  );
  const statuses = useMemo(
    () =>
      changes && "value" in changes
        ? new Map(
            changes.value.files.map((f) => [
              joinPath(folderPath(changes.value.top), f.path).replace(/\/+$/, ""),
              f.status,
            ]),
          )
        : undefined,
    [changes],
  );

  const open = (next: string) => onOpen({ path: next });
  const toolbar = (controls: ReactNode) => (
    <div className="yoke-file-bar">
      <button
        className="yoke-dock-icon"
        aria-label={uiText("parentFolder")}
        title={uiText("parentFolder")}
        disabled={!canGoUp}
        data-yoke-file-back={canGoUp && (!dir || relativeTo(base, path) !== "") ? "" : undefined}
        onClick={() => open(parent)}
      >
        <TreeIcon name="up" />
      </button>
      {(!previewOnly || dir) && (
        <RootPicker
          roots={roots}
          selected={selection?.root}
          onSelect={(root) => onOpen({ path: folderPath(root.path) }, root.wsId)}
        />
      )}
      <Breadcrumbs
        base={base}
        path={path}
        showRoot={roots.length < 2 || !selection?.root}
        onOpen={open}
      />
      {controls}
      {rawPdfUrl && (
        <a
          className="yoke-dock-icon"
          href={rawPdfUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={uiText("openPdfInNewTab")}
          title={uiText("openPdfInNewTab")}
        >
          <Icon name="external" size={14} />
        </a>
      )}
      <DockIcon
        icon="copy"
        label={uiText("copyPath")}
        onClick={() =>
          void copyText(path).then((copied) =>
            onNotify(copied ? "Path copied" : "Could not copy the path"),
          )
        }
      />
      {view && view.kind === "text" && view.path === view.ref && !view.truncated ? (
        <DownloadAction onClick={() => saveBlob([view.content], nameOf(path))} />
      ) : view && (selection?.canUpload || !dir) ? (
        <FileTransfer
          key={path}
          ws={selection?.ws ?? owner}
          hostId={hostId}
          path={selection?.path ?? path}
          download={
            view.kind === "dir" ? undefined : { size: view.size, raw: fileUrl(query, path, true) }
          }
          refresh={() => refresh((n) => n + 1)}
        />
      ) : null}
    </div>
  );

  return (
    <div className="yoke-file-explorer" data-preview={!dir} data-preview-only={previewOnly}>
      {dir && toolbar(null)}
      {(!previewOnly || dir) && (
        <FileTree
          key={base}
          query={query}
          root={base}
          selected={treePath}
          directory={dir ? { ...view, path } : undefined}
          revision={revision}
          statuses={statuses}
          onOpen={open}
        />
      )}
      {!dir && (
        <div className="yoke-file-preview">
          {view?.kind === "text" && !isPdf ? (
            <TextPreview
              key={JSON.stringify([path, sequence, target.line, target.endLine])}
              view={view}
              path={path}
              query={query}
              raw={fileUrl(query, path, true)}
              target={target}
              shared={shared}
              verified={verified}
              toolbar={toolbar}
              onOpen={onOpen}
              onAsk={onAsk}
            />
          ) : (
            <>
              {toolbar(null)}
              {!result && (
                <p className="file-note" role="status">
                  {uiText("loading")}
                </p>
              )}
              {result && "error" in result && (
                <div className="file-missing">
                  <p className="file-note file-error" role="alert">
                    {result.error}
                  </p>
                  {result.candidates && result.candidates.length > 0 && (
                    <div className="file-candidates">
                      <p className="file-note">{uiText("matchingFiles")}</p>
                      {result.candidates.map((candidate) => (
                        <button
                          key={candidate}
                          type="button"
                          className="yoke-file-row"
                          onClick={() => open(candidate)}
                        >
                          <FileIcon name={nameOf(candidate)} dir={false} />
                          <bdi>{candidate}</bdi>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {view?.kind === "image" &&
                (view.size < RAW_LIMIT ? (
                  <ImageFile key={path} src={fileUrl(query, path, true)} path={path} />
                ) : (
                  <p className="file-note">
                    {uiText("image") + " "}
                    {formatSize(view.size)}
                    {" " + uiText("downloadToView")}
                  </p>
                ))}
              {isPdf &&
                (rawPdfUrl ? (
                  <PdfFile key={path} src={rawPdfUrl} title={nameOf(path)} />
                ) : (
                  <p className="file-note">
                    {uiText("pdf") + " "}
                    {formatSize(view.size)}
                    {" " + uiText("downloadToView")}
                  </p>
                ))}
              {view?.kind === "binary" && !isPdf && (
                <p className="file-note">
                  {uiText("binaryFile") + " "}
                  {formatSize(view.size)}
                </p>
              )}
            </>
          )}
          {retry && <VerificationAlert retry={retry} />}
        </div>
      )}
    </div>
  );
}

function Breadcrumbs({
  base,
  path,
  showRoot,
  onOpen,
}: {
  base: string;
  path: string;
  showRoot: boolean;
  onOpen: (path: string) => void;
}) {
  useLocale();
  const crumbs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth;
  }, [path]);
  const rest = relativeTo(base, path);
  const parts = rest?.split("/").filter(Boolean) ?? [];
  const ancestors = [
    ...(showRoot ? [base] : []),
    ...parts.slice(0, -1).map((_, i) => joinPath(base, parts.slice(0, i + 1).join("/"))),
  ];
  return (
    <nav className="yoke-file-crumbs" aria-label={uiText("filePath")} title={path} ref={crumbs}>
      {parts.length > 0 &&
        ancestors.map((folder) => (
          <span key={folder}>
            <button onClick={() => onOpen(folder)}>{nameOf(folder)}</button>
            <Icon name="chevron" size={10} />
          </span>
        ))}
      <bdi aria-current="location">
        {rest === undefined ? path : (parts.at(-1) ?? nameOf(base))}
      </bdi>
    </nav>
  );
}

interface TreeProps {
  query: string;
  selected: string;
  directory?: Folder;
  revision: TreeRevision;
  statuses?: Map<string, ChangeStatus>;
  onOpen: (path: string) => void;
}

function FileTree({ root, ...props }: TreeProps & { root: string }) {
  useLocale();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const { selected, onOpen } = props;
  const isDirectory = !!props.directory;
  useEffect(() => {
    const rest = relativeTo(root, selected);
    if (!rest) return;
    const parts = rest.split("/");
    const dirs = parts
      .slice(0, isDirectory ? parts.length : -1)
      .map((_, i) => joinPath(root, parts.slice(0, i + 1).join("/")));
    setExpanded((open) =>
      dirs.every((dir) => open.has(dir)) ? open : new Set([...open, ...dirs]),
    );
  }, [root, selected, isDirectory]);

  function toggle(path: string) {
    const next = new Set(expanded);
    if (!next.delete(path)) {
      next.add(path);
      onOpen(path);
    }
    setExpanded(next);
  }

  return (
    <div className="yoke-file-tree" aria-label={uiText("fileExplorer")} role="group">
      <TreeBranch {...props} path={root} depth={0} expanded={expanded} toggle={toggle} />
    </div>
  );
}

function TreeBranch({
  path,
  depth,
  expanded,
  toggle,
  ...props
}: TreeProps & {
  path: string;
  depth: number;
  expanded: Set<string>;
  toggle: (path: string) => void;
}) {
  useLocale();
  const { query, directory, revision, selected, statuses, onOpen } = props;
  const current = directory && relativeTo(path, directory.path) === "" ? directory : undefined;
  const result = useResource<FileView>(current ? undefined : fileUrl(query, path), revision);
  const data =
    current ??
    (result && "value" in result && result.value.kind === "dir" ? result.value : undefined);
  if (!data)
    return (
      <p className="file-note">
        {result && "error" in result
          ? result.error
          : result
            ? uiText("folderUnavailable")
            : uiText("loading")}
      </p>
    );
  return (
    <>
      {data.entries.map((entry) => {
        const full = joinPath(path, entry.name);
        const open = expanded.has(full);
        const status = statuses?.get(folderPath(full));
        return (
          <div key={entry.name}>
            <button
              className="yoke-file-row"
              aria-expanded={entry.dir ? open : undefined}
              aria-current={relativeTo(full, selected) === "" ? "location" : undefined}
              title={entry.dir ? full : `${full} · ${formatSize(entry.size)}`}
              style={{ "--yoke-file-depth": depth } as CSSProperties}
              onClick={() => (entry.dir ? toggle(full) : onOpen(full))}
            >
              <span className="yoke-file-caret">
                {entry.dir && <Icon name={open ? "chevronDown" : "chevron"} size={12} />}
              </span>
              <FileIcon name={entry.name} dir={entry.dir} />
              <bdi>{entry.name}</bdi>
              {status && <StatusMark status={status} />}
            </button>
            {entry.dir && open && (
              <TreeBranch
                {...props}
                path={full}
                depth={depth + 1}
                expanded={expanded}
                toggle={toggle}
              />
            )}
          </div>
        );
      })}
      {!data.entries.length && <p className="file-note">{uiText("emptyFolder")}</p>}
      {data.truncated && <p className="file-note">{uiText("onlyTheFirstEntriesAreListed")}</p>}
    </>
  );
}

const CHANGE_LETTER: Record<ChangeStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
};
function StatusMark({ status }: { status: ChangeStatus }) {
  return (
    <span className="yoke-file-status" data-status={status} title={status}>
      {CHANGE_LETTER[status]}
    </span>
  );
}

function ImageFile({ src, path }: { src: string; path: string }) {
  return <ImagePreview src={src} path={path} />;
}

function PdfFile({ src, title }: { src: string; title: string }) {
  return (
    <div className="file-pdf">
      <iframe className="file-pdf-frame" src={src} title={title} />
    </div>
  );
}

function useLineSelection(content: string) {
  const reading = useContext(ReadingContext);
  const [selection, setSelection] = useState(() => reading?.selection);
  // Both the quote and its highlighted range refer to this exact version of the source.
  const current = selection?.content === content ? selection : undefined;
  if (selection && !current) setSelection(undefined);
  useLayoutEffect(() => {
    if (reading) reading.selection = current;
  }, [reading, current]);
  const pick = useCallback(
    (lines: PickedLines | null) => {
      setSelection((previous) =>
        lines ? { content, lines } : previous?.range ? previous : undefined,
      );
    },
    [content],
  );
  function clear() {
    document.getSelection()?.removeAllRanges();
    setSelection(undefined);
  }
  function choose(
    index: number,
    range: boolean,
    read: (start: number, end: number) => PickedLines | null,
  ) {
    const anchor = range ? (current?.anchor ?? index) : index;
    document.getSelection()?.removeAllRanges();
    const first = Math.min(index, anchor);
    const last = Math.max(index, anchor);
    const lines = read(first, last);
    setSelection(lines ? { content, lines, anchor, range: [first, last] } : undefined);
  }
  return {
    manual: current?.range && current.lines,
    range: current?.range,
    picked: current?.lines,
    pick,
    choose,
    clear,
  };
}

function VerificationAlert({ retry }: { retry: () => void }) {
  useLocale();
  return (
    <div className="preview-verification" role="alert">
      {uiText("couldNotVerifyTheLatestVersionShowing")}
      <button className="yoke-dock-button" type="button" onClick={retry}>
        {uiText("retry")}
      </button>
    </div>
  );
}

function QuoteBar({
  picked,
  source,
  verified,
  onAsk,
  clear,
}: {
  picked: PickedLines;
  source: boolean;
  verified: boolean;
  onAsk: () => void;
  clear: () => void;
}) {
  useLocale();
  return (
    <div className="yoke-quote-bar">
      <span>
        L{picked.from}
        {picked.to > picked.from && uiText("parameter2", { arg1: picked.to })}
      </span>
      <button
        className="yoke-quote-ask"
        disabled={!verified}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAsk}
      >
        {source ? uiText("addToDraft") : uiText("askInChat")}
      </button>
      <button
        className="yoke-dock-icon"
        data-yoke-clear-lines=""
        aria-label={uiText("clearLineSelection")}
        title={uiText("clearLineSelection")}
        onClick={clear}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

function TextPreview({
  view,
  path,
  query,
  raw,
  target,
  shared,
  verified,
  toolbar,
  onOpen,
  onAsk,
}: {
  view: Extract<FileView, { kind: "text" }>;
  path: string;
  query: string;
  raw: string;
  target: FileRef;
  shared: boolean;
  verified: boolean;
  toolbar: (actions: ReactNode) => ReactNode;
  onOpen: (ref: FileRef) => void;
  onAsk?: Quote;
}) {
  useLocale();
  const lang = languageFor(path);
  const markdown = lang === "markdown";
  const html = isHtmlPath(path);
  const previewable = markdown || html;
  const reading = useContext(ReadingContext);
  const [source, setSource] = useState(reading?.source ?? !!target.line);
  const [wrap, setWrap] = useState(reading?.wrap ?? false);
  useLayoutEffect(() => {
    if (reading) {
      reading.source = source;
      reading.wrap = wrap;
    }
  }, [reading, source, wrap]);
  const markdownView = useRef<HTMLDivElement>(null);
  useReadingScroll(markdownView, markdown && !source ? "markdown" : undefined);
  const selection = useLineSelection(view.content);
  const lines = useMemo(() => {
    const rows = view.content.split("\n");
    if (view.content.endsWith("\n")) rows.pop();
    return rows;
  }, [view.content]);
  const chooseLine = (index: number, range: boolean) =>
    selection.choose(index, range, (start, end) => ({
      from: start + 1,
      to: end + 1,
      text: lines.slice(start, end + 1).join("\n"),
    }));
  const clickLine = (event: MouseEvent<HTMLDivElement>) => {
    if (
      !onAsk ||
      wrap ||
      !(event.target instanceof Element) ||
      !event.target.closest(".code-view-inner")
    )
      return;
    const gutter = event.currentTarget.querySelector(".code-gutter");
    const native = document.getSelection();
    if (!gutter || (!event.shiftKey && native && !native.isCollapsed)) return;
    const index = Math.floor(
      (event.clientY - gutter.getBoundingClientRect().top) / SOURCE_LINE_HEIGHT,
    );
    if (index >= 0 && index < lines.length) chooseLine(index, event.shiftKey);
  };
  function canOpen(ref: string) {
    return !shared || !(DRIVE.test(ref) || ref.startsWith("/") || ref.startsWith("~"));
  }
  function openRef(value: string) {
    const ref = fileTarget(value);
    if (!canOpen(ref.path)) return;
    if (DRIVE.test(ref.path) || ref.path.startsWith("/") || ref.path.startsWith("~"))
      return onOpen(ref);
    const notesAt =
      view.ref && path.endsWith(view.ref)
        ? path.slice(0, path.length - view.ref.length)
        : undefined;
    if (view.ref && !/^\.\.?\//.test(ref.path)) {
      const inNotes = notesAt !== undefined && /^notes(\/|$)/.test(ref.path);
      return onOpen({ ...ref, path: inNotes ? notesAt + ref.path : ref.path });
    }
    let resolved = parentPath(path, shared);
    for (const part of folderPath(ref.path).split("/")) {
      if (part === "..") resolved = parentPath(resolved, shared);
      else if (part && part !== ".") resolved = joinPath(resolved, part);
    }
    onOpen({ ...ref, path: resolved || "." });
  }
  const resolveHtmlAsset: PreviewAssetResolver = useCallback(
    (rawRef: string, fromPath?: string) => {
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
      if (!clean || clean.startsWith("/") || DRIVE.test(clean) || clean.startsWith("~"))
        return null;
      const anchor = fromPath ?? path;
      let resolved = parentPath(anchor, shared);
      for (const part of clean.split("/")) {
        if (part === "..") {
          const up = parentPath(resolved, shared);
          if (shared && up === resolved) return null;
          resolved = up;
        } else if (part && part !== ".") {
          resolved = joinPath(resolved, part);
        }
      }
      if (!resolved || resolved === ".") return null;
      return { path: resolved, url: fileUrl(query, resolved, true) };
    },
    [path, query, shared],
  );
  const manual = selection.manual;
  const picked = selection.picked;
  return (
    <>
      {toolbar(
        <>
          {previewable && (
            <button
              className="yoke-dock-button"
              onClick={() => {
                selection.clear();
                setSource((old) => !old);
              }}
            >
              {source ? uiText("preview") : uiText("source")}
            </button>
          )}
          {(!previewable || source) && (
            <button
              type="button"
              className="yoke-dock-button"
              aria-pressed={wrap}
              onClick={() => {
                selection.clear();
                setWrap(!wrap);
              }}
            >
              {uiText("wrap")}
            </button>
          )}
          <button
            type="button"
            className="yoke-dock-button"
            onClick={() => void copyText(view.content)}
          >
            {uiText("copy")}
          </button>
        </>,
      )}
      {html && !source ? (
        <HtmlPreview
          content={view.content}
          truncated={view.truncated}
          size={view.size}
          rawUrl={raw}
          title={nameOf(path)}
          resolveAsset={resolveHtmlAsset}
          onOpenLink={(href) => {
            const linked = linkFileRef(href);
            if (linked) openRef(linked);
          }}
          onShowSource={() => {
            selection.clear();
            setSource(true);
          }}
        />
      ) : markdown && !source ? (
        <div className="file-markdown message-content" ref={markdownView}>
          <ProsePathContext.Provider value={canOpen}>
            <FileOpenContext.Provider value={openRef}>
              <MdBlock>{view.content}</MdBlock>
            </FileOpenContext.Provider>
          </ProsePathContext.Provider>
        </div>
      ) : (
        <div
          className="yoke-source"
          aria-label={uiText("fileSource")}
          role="group"
          tabIndex={0}
          data-picked={!!manual}
          style={
            manual
              ? ({
                  "--yoke-first-line": manual.from - 1,
                  "--yoke-line-count": manual.to - manual.from + 1,
                } as CSSProperties)
              : undefined
          }
          onMouseDown={(event) => {
            if (onAsk && event.shiftKey) event.preventDefault();
          }}
          onClick={clickLine}
          onKeyDown={(event) => {
            if (
              !onAsk ||
              wrap ||
              event.target !== event.currentTarget ||
              !["ArrowUp", "ArrowDown"].includes(event.key)
            )
              return;
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            const index = manual
              ? step > 0
                ? manual.to
                : manual.from - 2
              : (target.line ?? 1) - 1;
            chooseLine(Math.max(0, Math.min(lines.length - 1, index)), event.shiftKey);
          }}
        >
          <CodeView
            content={view.content}
            lang={lang}
            target={target}
            onPick={onAsk && selection.pick}
            exactSelection={shared}
            wrap={wrap}
          />
        </div>
      )}
      {view.truncated && (!html || source) && (
        <p className="file-note">
          {uiText("showingTheFirst") + " "}
          {formatSize(utf8Length(view.content))}
          {" " + uiText("of") + " "}
          {formatSize(view.size)}.
        </p>
      )}
      {picked && onAsk && (
        <QuoteBar
          picked={picked}
          source={shared}
          verified={verified}
          clear={selection.clear}
          onAsk={() => {
            onAsk({ ...picked, path, lang });
            selection.clear();
          }}
        />
      )}
    </>
  );
}

export function ChangedPreview({
  owner,
  dir,
  changes,
  changed,
  revision,
  onOpen,
  onAsk,
  onBack,
}: {
  owner: string;
  dir: string;
  changes: Pick<Changes, "top" | "against">;
  changed: ChangedFile;
  revision?: TreeRevision;
  onOpen: (ws: string, path: string) => void;
  onAsk: Quote;
  onBack?: () => void;
}) {
  useLocale();
  const query = new URLSearchParams({
    ws: owner,
    dir,
    path: changed.path,
    against: changes.against,
  });
  if (changed.oldPath) query.set("old", changed.oldPath);
  if (changed.status === "untracked") query.set("untracked", "1");
  const reading = useContext(ReadingContext);
  const { result, verified, retry } = usePreviewResource<FileDiff>(
    `api/diff/file?${query.toString()}`,
    revision,
    reading?.diff,
  );
  const diff = result && "value" in result ? result.value : undefined;
  const path = joinPath(folderPath(changes.top), changed.path);
  const [split, setSplit] = useState(reading?.split ?? false);
  useLayoutEffect(() => {
    if (reading) reading.split = split;
  }, [reading, split]);
  return (
    <div className="yoke-file-preview">
      <div className="yoke-file-bar">
        {onBack && (
          <button
            className="yoke-dock-icon"
            data-yoke-file-back=""
            aria-label={uiText("allChanges")}
            title={uiText("allChanges")}
            onClick={onBack}
          >
            <TreeIcon name="up" />
          </button>
        )}
        <bdi className="yoke-change-path" title={path}>
          {changed.path}
        </bdi>
        {changed.status !== "deleted" && (
          <button className="yoke-dock-button" onClick={() => onOpen(owner, path)}>
            {uiText("open")}
          </button>
        )}
        <div className="diff-mode" role="group" aria-label={uiText("diffLayout")}>
          <button
            type="button"
            className="yoke-dock-button"
            aria-pressed={!split}
            onClick={() => setSplit(false)}
          >
            {uiText("unified")}
          </button>
          <button
            type="button"
            className="yoke-dock-button"
            aria-pressed={split}
            onClick={() => setSplit(true)}
          >
            {uiText("split")}
          </button>
        </div>
      </div>
      {!result && (
        <p className="file-note" role="status">
          {uiText("loading")}
        </p>
      )}
      {result && "error" in result && (
        <p className="file-note file-error" role="alert">
          {result.error}
        </p>
      )}
      {diff &&
        (split ? (
          <DiffView diff={diff} lang={languageFor(path)} split />
        ) : (
          <SelectableDiff
            key={query.toString()}
            diff={diff}
            path={path}
            verified={verified}
            onAsk={onAsk}
          />
        ))}
      {retry && <VerificationAlert retry={retry} />}
    </div>
  );
}

function SelectableDiff({
  diff,
  path,
  verified,
  onAsk,
}: {
  diff: FileDiff;
  path: string;
  verified: boolean;
  onAsk: Quote;
}) {
  useLocale();
  const selection = useLineSelection(diff.diff);
  const rows = useMemo(() => parseDiff(diff.diff), [diff.diff]);
  const { range, picked, clear } = selection;
  return (
    <>
      <div
        className="yoke-source"
        role="group"
        aria-label={uiText("fileDiff")}
        data-picked={!!selection.manual && !!range}
        style={
          range
            ? ({
                "--yoke-first-line": range[0],
                "--yoke-line-count": range[1] - range[0] + 1,
              } as CSSProperties)
            : undefined
        }
        onMouseDown={(event) => {
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={(event) => {
          if (
            !(event.target instanceof Element) ||
            (!event.shiftKey && document.getSelection()?.isCollapsed === false)
          )
            return;
          const row = event.target.closest<HTMLElement>("[data-row]");
          if (!row) return;
          selection.choose(Number(row.dataset.row), event.shiftKey, (first, last) =>
            pickRows(rows.slice(first, last + 1)),
          );
        }}
      >
        <DiffView diff={diff} lang={languageFor(path)} onPick={selection.pick} />
      </div>
      {picked && (
        <QuoteBar
          picked={picked}
          source={false}
          verified={verified}
          clear={clear}
          onAsk={() => {
            onAsk({ ...picked, path, lang: "diff" });
            clear();
          }}
        />
      )}
    </>
  );
}

export function TasksPane({ sessions, actions }: { sessions: Workspace[]; actions: TaskActions }) {
  useLocale();
  const sections = sessions.filter(
    (workspace) => workspace.archivedAt == null && workspace.agents.some(hasWork),
  );
  return (
    <div className="yoke-dock-list">
      {!sections.length && <p className="file-note">{uiText("noBackgroundTasksOrWakeUps")}</p>}
      {sections.map((workspace) => (
        <section key={workspace.id} className="yoke-task-session" aria-label={workspace.name}>
          <h3>{workspace.name}</h3>
          {workspace.agents.filter(hasWork).map((agent) => (
            <div key={agent.id} className="yoke-task-agent">
              <h4>{agent.name}</h4>
              <AgentTasks session={workspace} agent={agent} actions={actions} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

export function DevicePane({
  hosts,
  connected,
  workspace,
  chats,
  worker,
  onConversation,
  onStart,
  onSearch,
  onAsk,
  onNotify,
}: {
  hosts: HostInfo[];
  connected: boolean;
  workspace?: Workspace;
  chats: Workspace[];
  worker?: { name: string; devices: readonly { id: string }[] };
  onConversation: (id: string) => void;
  onStart: (id: string, worker: boolean) => void;
  onSearch?: () => void;
  onAsk?: Quote;
  onNotify: (message: string) => void;
}) {
  useLocale();
  const [choice, setChoice] = useState<ShareTarget>();
  const phones = useAndroidDevices();
  const [file, setFile] = useState<FileRef>({ path: "." });
  const back = () => setChoice(undefined);
  useTransient(back, !!choice);
  if (choice) {
    const host = hosts.find((h) => h.id === choice.device);
    const share =
      connected && host?.connected
        ? host.shares?.find((s) => s.id === choice.share && s.version === choice.version)
        : undefined;
    const name =
      host && share
        ? `${deviceLabel(host, hosts)} · ${deviceLabel(share, host.shares ?? [])}`
        : undefined;
    return (
      <>
        <div className="yoke-device-path">
          <button className="yoke-dock-button" data-yoke-device-back="" onClick={back}>
            {uiText("devices")}
          </button>
          <bdi title={name}>{name}</bdi>
        </div>
        {name ? (
          <FileExplorer
            owner={choice}
            hostId={choice.device}
            target={file}
            onOpen={setFile}
            onAsk={onAsk && ((quote) => onAsk({ ...quote, source: name }))}
            onNotify={onNotify}
          />
        ) : (
          <p className="file-note file-error" role="alert">
            {uiText("sharedFolderUnavailableSelectAnOnlineDevice")}
          </p>
        )}
      </>
    );
  }
  return (
    <div className="yoke-dock-list">
      {onSearch && (
        <button className="yoke-device-row yoke-device-search" onClick={onSearch}>
          <Icon name="search" size={14} />
          {uiText("searchAcrossDevices")}
        </button>
      )}
      <DeviceSurfaces
        outsideHosts={hosts}
        empty={!hosts.length && <p className="file-note">{uiText("noDevicesFound")}</p>}
      />
      {hosts.map((host) => {
        const name = deviceLabel(host, hosts);
        const online = connected && host.connected;
        const conversations = chats.filter((chat) => chat.hostId === host.id);
        return (
          <section key={host.id} className="yoke-device-section" aria-label={name}>
            <div className="yoke-device-heading">
              <Icon name="hosts" size={14} />
              <strong>{name}</strong>
              {workspace?.hostId === host.id && <span>{uiText("currentChat")}</span>}
              <span className="yoke-device-status" data-online={online}>
                {online ? uiText("online2") : uiText("offline4")}
              </span>
            </div>
            <DeviceSurfaces
              hostId={host.id}
              workspaceId={
                workspace?.hostId === host.id && !workspace.archivedAt ? workspace.id : undefined
              }
            />
            {online && host.taskChat && (
              <div className="yoke-device-actions">
                <button
                  className="yoke-dock-button"
                  aria-label={uiText("newChatOnParameter", { arg1: name })}
                  onClick={() => onStart(host.id, false)}
                >
                  {uiText("newChat")}
                </button>
                {worker?.devices.some((device) => device.id === host.id) && (
                  <button
                    className="yoke-dock-button"
                    aria-label={uiText("newWorkerOnParameter", { arg1: name })}
                    onClick={() => onStart(host.id, true)}
                  >
                    {uiText("newWorker2") + " "}
                    {worker.name}
                  </button>
                )}
              </div>
            )}
            {conversations.length > 0 && (
              <details>
                <summary>
                  {uiText("otherChats")}
                  {conversations.length})
                </summary>
                {conversations.map((chat) => (
                  <button
                    key={chat.id}
                    className="yoke-device-row"
                    onClick={() => onConversation(chat.id)}
                  >
                    <bdi>{chat.name}</bdi>
                    {chat.project && <span>{chat.project}</span>}
                  </button>
                ))}
              </details>
            )}
            {online &&
              host.shares?.map((share) => (
                <button
                  key={share.id}
                  className="yoke-device-row"
                  aria-label={uiText("parameterReadOnly", {
                    arg1: deviceLabel(share, host.shares ?? []),
                  })}
                  onClick={() => {
                    setFile({ path: "." });
                    setChoice({ device: host.id, share: share.id, version: share.version });
                  }}
                >
                  <FileIcon name={share.label} dir />
                  <bdi>{deviceLabel(share, host.shares ?? [])}</bdi>
                  <span>{uiText("readOnly")}</span>
                </button>
              ))}
            {online && !phones.has(host.id) && !host.shares && (
              <p className="file-note">{uiText("updateThisDeviceToShareFolders")}</p>
            )}
            {online && !phones.has(host.id) && host.shares?.length === 0 && (
              <p className="file-note">
                {uiText("noFoldersSharedAddAReadOnly") + " "}
                <code>node.shares</code>
                {" " + uiText("inThisDeviceS") + " "}
                <code>config.toml</code>.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
