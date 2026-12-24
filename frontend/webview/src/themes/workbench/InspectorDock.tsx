import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { ShareTarget } from "agent-team-wire/protocol/shares";
import { RAW_LIMIT } from "agent-team-wire/protocol/files";
import type { ThemeProps } from "../../appearance";
import { copyText } from "../../chat/clipboard";
import { FileOpenContext, fileTarget, type FileRef } from "../../chat/fileRef";
import { MdBlock, ProsePathContext } from "../../chat/markdown";
import { deviceLabel } from "../../core/device-label";
import { DRIVE, folderPath } from "../../core/file-path";
import { useTransient } from "../../core/navigation";
import { formatSize, utf8Length } from "../../format";
import {
  ChangeCount,
  changeTotals,
  changeTree,
  DiffView,
  parseDiff,
  pickRows,
  type ChangedFile,
  type ChangeStatus,
  type Changes,
  type FileDiff,
} from "../../panels/ChangesView";
import { CodeView, languageFor, type CodeQuote, type FileView } from "../../panels/FilesPanel";
import { DownloadAction, FileTransfer, saveBlob } from "../../panels/FileTransfer";
import { fileQuery, resolveFileTarget, type FileRoot } from "../../panels/file-target";
import { FileIcon, Icon } from "../../panels/Icon";
import { fileUrl, gitUrl, joinPath, useResource } from "../../panels/fileResources";
import type { PickedLines } from "../../panels/selection";
import { AgentTasks, hasWork, workCount, type TaskActions } from "../../panels/SessionTasks";
import { pluginState } from "agent-team-wire/protocol/plugin";
import type { z } from "zod";
import { PluginWorkspace } from "../../plugin/PluginView";
import type { HostInfo, Workspace } from "../../state/useServer";
import { DeviceSurfaces, useAndroidDevices } from "../../surface/DeviceSurfaces";
import { TaskSearchDialog } from "../../workspace/TaskSearchDialog";
import { TaskSearchPanel } from "../../workspace/TaskSearchPanel";
import { WbIcon } from "./icons";

const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 300;
const MAX_WIDTH = 760;
const SOURCE_LINE_HEIGHT = 18;
const NO_ROOTS: FileRoot[] = [];
type View = "files" | "changes" | "tasks" | "view" | "devices" | "search";
type InspectorProps = ThemeProps & {
  tasksOpen: boolean;
  onToggleTasks: () => void;
  viewOpen?: boolean;
  onToggleView?: () => void;
  hasPluginView?: boolean;
  pluginState?: z.infer<typeof pluginState>;
  pluginViewTitle?: string;
};
type Quote = (quote: CodeQuote) => void;
type Folder = Extract<FileView, { kind: "dir" }>;

export function InspectorDock({
  server,
  nav,
  controllers: { inspector, session, composer, tree, notify },
  tasksOpen,
  onToggleTasks,
  viewOpen = false,
  onToggleView = () => {},
  hasPluginView = false,
  pluginState,
  pluginViewTitle,
}: InspectorProps) {
  const { activeWs, activeProject } = session;
  const { files, fileOwner, openPanel, taskSearch, searchable } = inspector;
  const canBrowse = !!activeWs && !activeWs.task;
  const canTask = !!activeWs;
  const view: View | undefined = inspector.devicesOpen
    ? "devices"
    : tasksOpen && canTask
      ? "tasks"
      : viewOpen && hasPluginView
        ? "view"
        : ((canBrowse ? openPanel : undefined) ?? (taskSearch ? "search" : undefined));
  const isRouted = view === "files" || view === "changes";
  const [localMax, setLocalMax] = useState<View>();
  const maximized = isRouted ? inspector.panelMax : view !== undefined && localMax === view;
  const [dragWidth, setDragWidth] = useState<number>();
  const drag = useRef<{ pointer: number; x: number; width: number } | undefined>(undefined);
  const root = useRef<HTMLElement>(null);
  const devicesTab = useRef<HTMLButtonElement>(null);
  const tabId = useId();
  const width = dragWidth ?? boundedWidth(inspector.filesWidth ?? DEFAULT_WIDTH);
  const tasks = workCount(inspector.tasks.sessions);

  useLayoutEffect(() => {
    if (view === "devices" && document.activeElement?.closest(".wb-board"))
      devicesTab.current?.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    if (localMax !== view) setLocalMax(undefined);
  }, [localMax, view]);

  const ask: Quote = (quote) => {
    if (nav.route.board) inspector.closeBoard();
    if (view === "devices") inspector.setDevices(false);
    setLocalMax(undefined);
    composer.askAbout(quote);
  };

  function toggleMax() {
    if (isRouted) inspector.toggleMax();
    else setLocalMax(maximized ? undefined : view);
  }

  function close() {
    if (view === "devices") inspector.setDevices(false);
    else if (view === "tasks") onToggleTasks();
    else if (view === "view") onToggleView();
    else if (view === "search") inspector.cancelTaskSearch();
    else inspector.closePanel();
  }

  function select(next: View) {
    if (next === view) return;
    if (next === "search" && !taskSearch) {
      if (view === "devices") inspector.searchFromDevices();
      else inspector.toggleSearch();
      return;
    }
    if (view === "tasks") onToggleTasks();
    if (view === "view") onToggleView();
    if (view === "devices") inspector.setDevices(false);
    if (next === "tasks") onToggleTasks();
    else if (next === "view") onToggleView();
    else if (next === "devices") inspector.setDevices(true);
    else if (next === "files" || next === "changes") inspector.selectPanel(next);
  }

  const esc = useRef<(event: KeyboardEvent) => void>(() => {});
  esc.current = (event) => {
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (
      !view ||
      nav.route.settings ||
      nav.route.agents !== undefined ||
      document.querySelector(".wb-root :is([role='dialog'], .dialog-overlay)")
    )
      return;
    if (!maximized && target?.closest(".wb-board, textarea, [contenteditable='true']")) return;
    event.preventDefault();
    const clear = root.current?.querySelector<HTMLButtonElement>("[data-wb-clear-lines]");
    const back =
      root.current?.querySelector<HTMLButtonElement>("[data-wb-file-back]:enabled") ??
      root.current?.querySelector<HTMLButtonElement>("[data-wb-device-back]");
    if (clear) clear.click();
    else if (maximized) toggleMax();
    else if (back) back.click();
    else close();
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing)
        esc.current(event);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  const searchDialog = activeWs?.task && inspector.searchPromptOpen && server.connected && (
    <div className="wb-search-authorization">
      <TaskSearchDialog
        agents={activeWs.agents}
        hosts={server.hosts}
        onGrant={inspector.confirmSearch}
        onClose={inspector.closeSearch}
      />
    </div>
  );
  if (!view) return searchDialog || null;

  const tabs: { id: View; label: string; count?: number }[] = [
    ...(canBrowse
      ? ([
          { id: "files", label: "Files" },
          { id: "changes", label: "Changes" },
        ] as const)
      : []),
    ...(canTask ? ([{ id: "tasks", label: "Tasks", count: tasks }] as const) : []),
    ...(hasPluginView ? ([{ id: "view", label: pluginViewTitle || "View" }] as const) : []),
    { id: "devices", label: "Devices" },
    ...(searchable || taskSearch ? ([{ id: "search", label: "Search" }] as const) : []),
  ];

  return (
    <>
      <aside
        className="wb-inspector"
        aria-label="Inspector"
        ref={root}
        data-maximized={maximized}
        style={{ "--wb-inspector-width": `${width}px` } as CSSProperties}
      >
        {!maximized && (
          <div
            className="wb-inspector-resizer"
            role="separator"
            tabIndex={0}
            aria-label="Resize inspector"
            aria-orientation="vertical"
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            aria-valuenow={width}
            onDoubleClick={() => inspector.setFilesWidth(null)}
            onKeyDown={(event) => {
              const next = {
                ArrowLeft: width + 20,
                ArrowRight: width - 20,
                Home: MIN_WIDTH,
                End: MAX_WIDTH,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              inspector.setFilesWidth(boundedWidth(next));
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              const displayed = root.current?.getBoundingClientRect().width || width;
              drag.current = { pointer: event.pointerId, x: event.clientX, width: displayed };
              event.currentTarget.setPointerCapture?.(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (start?.pointer === event.pointerId)
                setDragWidth(boundedWidth(start.width + start.x - event.clientX));
            }}
            onPointerUp={(event) => {
              const start = drag.current;
              if (start?.pointer !== event.pointerId) return;
              drag.current = undefined;
              setDragWidth(undefined);
              if (event.clientX !== start.x)
                inspector.setFilesWidth(boundedWidth(start.width + start.x - event.clientX));
            }}
            onLostPointerCapture={() => {
              drag.current = undefined;
              setDragWidth(undefined);
            }}
            onPointerCancel={() => {
              drag.current = undefined;
              setDragWidth(undefined);
            }}
          />
        )}
        <header className="wb-inspector-head">
          <div
            className="wb-inspector-tabs"
            role="tablist"
            aria-label="Inspector views"
            onKeyDown={(event) => {
              const active = tabs.findIndex((tab) => tab.id === view);
              const normal = {
                ArrowLeft: active - 1,
                ArrowRight: active + 1,
                Home: 0,
                End: tabs.length - 1,
              }[event.key];
              if (normal === undefined) return;
              event.preventDefault();
              const index = (normal + tabs.length) % tabs.length;
              event.currentTarget
                .querySelectorAll<HTMLButtonElement>("[role='tab']")
                [index]?.focus();
              select(tabs[index].id);
            }}
          >
            {tabs.map(({ id, label, count }) => (
              <button
                key={id}
                id={`${tabId}-${id}`}
                ref={id === "devices" ? devicesTab : undefined}
                role="tab"
                aria-label={count ? `${label} ${count}` : undefined}
                aria-selected={id === view}
                aria-controls={`${tabId}-panel`}
                tabIndex={id === view ? 0 : -1}
                onClick={() => select(id)}
              >
                {label}
                {!!count && <span className="wb-inspector-count">{count}</span>}
              </button>
            ))}
          </div>
          <DockIcon
            icon={maximized ? "restore" : "maximize"}
            label={maximized ? "Restore inspector" : "Maximize inspector"}
            onClick={toggleMax}
          />
          <DockIcon icon="close" label="Close inspector" onClick={close} />
        </header>
        <div
          className="wb-inspector-body"
          id={`${tabId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-${view}`}
        >
          {view === "files" &&
            files &&
            (fileOwner && !fileOwner.task ? (
              <FileExplorer
                key={files.wsId}
                owner={fileOwner.id}
                hostId={fileOwner.hostId}
                cwd={fileOwner.cwd}
                git={fileOwner.git}
                roots={inspector.roots}
                target={files.ref}
                sequence={files.seq}
                onOpen={(ref, owner) => inspector.keepFile(ref, owner ?? files.wsId)}
                onAsk={ask}
                onNotify={notify}
              />
            ) : (
              <p className="file-note">File workspace unavailable.</p>
            ))}
          {view === "changes" && activeWs && (
            <ChangesPane
              key={activeWs.id}
              workspace={activeWs}
              roots={inspector.roots}
              onOpen={(ws, path) => inspector.showFile(ws, { path })}
              onAsk={ask}
            />
          )}
          {view === "tasks" && (
            <TasksPane sessions={inspector.tasks.sessions} actions={inspector.tasks.actions} />
          )}
          {view === "view" && activeWs && (
            <PluginWorkspace
              workspaceId={activeWs.id}
              state={pluginState}
              onChat={close}
              messages={activeWs.messages}
            />
          )}
          {view === "devices" && (
            <DevicePane
              key={activeWs?.id ?? ""}
              hosts={server.hosts}
              connected={server.connected}
              workspace={activeWs}
              chats={tree.deviceChats}
              worker={
                activeProject && activeWs?.archivedAt == null
                  ? { name: activeProject.name, devices: tree.workerTargets.devices }
                  : undefined
              }
              onConversation={session.openWorkspace}
              onStart={inspector.openDeviceConversation}
              onSearch={searchable && !taskSearch ? inspector.searchFromDevices : undefined}
              onAsk={activeWs && activeWs.archivedAt == null ? ask : undefined}
              onNotify={notify}
            />
          )}
          {view === "search" && taskSearch && activeWs && (
            <div className="wb-search-results">
              <TaskSearchPanel
                key={taskSearch.requestId}
                search={taskSearch}
                hosts={server.hosts}
                agent={activeWs.agents.find((a) => a.id === taskSearch.agentId)?.name}
                connected={server.connected}
                onExtract={inspector.extractImages}
                onQuote={activeWs.archivedAt == null ? ask : undefined}
                onClose={inspector.cancelTaskSearch}
                onRetry={inspector.retrySearch}
              />
            </div>
          )}
        </div>
      </aside>
      {searchDialog}
    </>
  );
}

function boundedWidth(width: number) {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)));
}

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
      className="wb-dock-icon"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <WbIcon name={icon} size={14} />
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
  if (roots.length < 2) return null;
  return (
    <select
      className="wb-dock-roots"
      aria-label="Folder"
      value={selected?.wsId ?? selected?.path ?? ""}
      onChange={(event) => {
        const folder = roots.find((root) => (root.wsId ?? root.path) === event.currentTarget.value);
        if (folder) onSelect(folder);
      }}
    >
      {!selected && (
        <option value="" disabled>
          Elsewhere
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
  roots?: FileRoot[];
  target: FileRef;
  sequence?: string;
  onOpen: (ref: FileRef, owner?: string) => void;
  onAsk?: Quote;
  onNotify: (message: string) => void;
  previewOnly?: boolean;
}) {
  const shared = typeof owner !== "string";
  const query = fileQuery(owner);
  const [revision, refresh] = useState(0);
  const result = useResource<FileView>(fileUrl(query, target.path), revision);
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
  const canGoUp = path !== parent && (!shared || path !== ".");
  const treePath = relativeTo(base, path) !== undefined ? path : base;
  const changes = useResource<Changes>(
    git && !previewOnly ? gitUrl(query, selection?.dir ?? cwd) : undefined,
    git?.dirty,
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
    <div className="wb-file-bar">
      <button
        className="wb-dock-icon"
        aria-label="Parent folder"
        title="Parent folder"
        disabled={!canGoUp}
        data-wb-file-back={canGoUp && (!dir || relativeTo(base, path) !== "") ? "" : undefined}
        onClick={() => open(parent)}
      >
        <Icon name="up" />
      </button>
      <RootPicker
        roots={roots}
        selected={selection?.root}
        onSelect={(root) => onOpen({ path: folderPath(root.path) }, root.wsId)}
      />
      <Breadcrumbs
        base={base}
        path={path}
        showRoot={roots.length < 2 || !selection?.root}
        onOpen={open}
      />
      {controls}
      <DockIcon
        icon="copy"
        label="Copy path"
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
    <div className="wb-file-explorer" data-preview={!dir} data-preview-only={previewOnly}>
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
        <div className="wb-file-preview">
          {view?.kind === "text" ? (
            <TextPreview
              key={`${path}:${sequence ?? ""}:${target.line ?? ""}:${target.endLine ?? ""}`}
              view={view}
              path={path}
              target={target}
              shared={shared}
              toolbar={toolbar}
              onOpen={onOpen}
              onAsk={onAsk}
            />
          ) : (
            <>
              {toolbar(null)}
              {!result && (
                <p className="file-note" role="status">
                  Loading…
                </p>
              )}
              {result && "error" in result && (
                <p className="file-note file-error" role="alert">
                  {result.error}
                </p>
              )}
              {view?.kind === "image" &&
                (view.size < RAW_LIMIT ? (
                  <ImageFile key={path} src={fileUrl(query, path, true)} path={path} />
                ) : (
                  <p className="file-note">Image · {formatSize(view.size)} · Download to view</p>
                ))}
              {view?.kind === "binary" && (
                <p className="file-note">Binary file · {formatSize(view.size)}</p>
              )}
            </>
          )}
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
    <nav className="wb-file-crumbs" aria-label="File path" title={path} ref={crumbs}>
      {parts.length > 0 &&
        ancestors.map((folder) => (
          <span key={folder}>
            <button onClick={() => onOpen(folder)}>{nameOf(folder)}</button>
            <WbIcon name="chevron" size={10} />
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
  revision: number;
  statuses?: Map<string, ChangeStatus>;
  onOpen: (path: string) => void;
}

function FileTree({ root, ...props }: TreeProps & { root: string }) {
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
    <div className="wb-file-tree" aria-label="File explorer" role="group">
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
  const { query, directory, revision, selected, statuses, onOpen } = props;
  const current = directory && relativeTo(path, directory.path) === "" ? directory : undefined;
  const result = useResource<FileView>(current ? undefined : fileUrl(query, path), revision);
  const data =
    current ??
    (result && "value" in result && result.value.kind === "dir" ? result.value : undefined);
  if (!data)
    return (
      <p className="file-note">
        {result && "error" in result ? result.error : result ? "Folder unavailable." : "Loading…"}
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
              className="wb-file-row"
              aria-expanded={entry.dir ? open : undefined}
              aria-current={relativeTo(full, selected) === "" ? "location" : undefined}
              title={entry.dir ? full : `${full} · ${formatSize(entry.size)}`}
              style={{ "--wb-file-depth": depth } as CSSProperties}
              onClick={() => (entry.dir ? toggle(full) : onOpen(full))}
            >
              <span className="wb-file-caret">
                {entry.dir && <WbIcon name={open ? "chevronDown" : "chevron"} size={12} />}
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
      {!data.entries.length && <p className="file-note">Empty folder</p>}
      {data.truncated && <p className="file-note">Only the first entries are listed.</p>}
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
    <span className="wb-file-status" data-status={status} title={status}>
      {CHANGE_LETTER[status]}
    </span>
  );
}

function ImageFile({ src, path }: { src: string; path: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <p className="file-note file-error" role="alert">
      Image unavailable. Try downloading the file.
    </p>
  ) : (
    <div className="file-image">
      <img src={src} alt={path} onError={() => setFailed(true)} />
    </div>
  );
}

function useLineSelection() {
  const [manual, setManual] = useState<PickedLines | null>(null);
  const [native, setNative] = useState<PickedLines | null>(null);
  const anchor = useRef<number | undefined>(undefined);
  const pick = useCallback((lines: PickedLines | null) => {
    if (lines) {
      anchor.current = undefined;
      setManual(null);
    }
    setNative(lines);
  }, []);
  const clear = () => {
    document.getSelection()?.removeAllRanges();
    anchor.current = undefined;
    setManual(null);
    setNative(null);
  };
  function choose(
    index: number,
    range: boolean,
    read: (start: number, end: number) => PickedLines | null,
  ) {
    if (!range || anchor.current === undefined) anchor.current = index;
    document.getSelection()?.removeAllRanges();
    setNative(null);
    setManual(read(Math.min(index, anchor.current), Math.max(index, anchor.current)));
  }
  return { manual, picked: native ?? manual, pick, choose, clear };
}

function QuoteBar({
  picked,
  source,
  onAsk,
  clear,
}: {
  picked: PickedLines;
  source: boolean;
  onAsk: () => void;
  clear: () => void;
}) {
  return (
    <div className="wb-quote-bar">
      <span>
        L{picked.from}
        {picked.to > picked.from && `–${picked.to}`}
      </span>
      <button
        className="wb-quote-ask"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAsk}
      >
        {source ? "Add to draft" : "Ask in chat"}
      </button>
      <button
        className="wb-dock-icon"
        data-wb-clear-lines=""
        aria-label="Clear line selection"
        title="Clear line selection"
        onClick={clear}
      >
        <WbIcon name="close" size={13} />
      </button>
    </div>
  );
}

function TextPreview({
  view,
  path,
  target,
  shared,
  toolbar,
  onOpen,
  onAsk,
}: {
  view: Extract<FileView, { kind: "text" }>;
  path: string;
  target: FileRef;
  shared: boolean;
  toolbar: (actions: ReactNode) => ReactNode;
  onOpen: (ref: FileRef) => void;
  onAsk?: Quote;
}) {
  const lang = languageFor(path);
  const markdown = lang === "markdown";
  const [source, setSource] = useState(!!target.line);
  const [wrap, setWrap] = useState(false);
  const selection = useLineSelection();
  const lines = useMemo(() => view.content.replace(/\n$/, "").split("\n"), [view.content]);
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
  const manual = selection.manual;
  const picked = selection.picked;
  return (
    <>
      {toolbar(
        <>
          {markdown && (
            <button
              className="wb-dock-button"
              onClick={() => {
                selection.clear();
                setSource((old) => !old);
              }}
            >
              {source ? "Preview" : "Source"}
            </button>
          )}
          {(!markdown || source) && (
            <button
              type="button"
              className="wb-dock-button"
              aria-pressed={wrap}
              onClick={() => {
                selection.clear();
                setWrap(!wrap);
              }}
            >
              Wrap
            </button>
          )}
          <button
            type="button"
            className="wb-dock-button"
            onClick={() => void copyText(view.content)}
          >
            Copy
          </button>
        </>,
      )}
      {markdown && !source ? (
        <div className="file-markdown message-content">
          <ProsePathContext.Provider value={canOpen}>
            <FileOpenContext.Provider value={openRef}>
              <MdBlock>{view.content}</MdBlock>
            </FileOpenContext.Provider>
          </ProsePathContext.Provider>
        </div>
      ) : (
        <div
          className="wb-source"
          aria-label="File source"
          role="group"
          tabIndex={0}
          data-picked={!!manual}
          style={
            manual
              ? ({
                  "--wb-first-line": manual.from - 1,
                  "--wb-line-count": manual.to - manual.from + 1,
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
      {view.truncated && (
        <p className="file-note">
          Showing the first {formatSize(utf8Length(view.content))} of {formatSize(view.size)}.
        </p>
      )}
      {picked && onAsk && (
        <QuoteBar
          picked={picked}
          source={shared}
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

function ChangesPane({
  workspace,
  roots,
  onOpen,
  onAsk,
}: {
  workspace: Workspace;
  roots: FileRoot[];
  onOpen: (ws: string, path: string) => void;
  onAsk: Quote;
}) {
  const own = {
    label: nameOf(workspace.cwd),
    path: workspace.cwd,
    wsId: workspace.id,
    hostId: workspace.hostId,
  };
  const [rootId, setRootId] = useState(workspace.id);
  const folder = roots.find((r) => r.wsId === rootId) ?? own;
  const owner = folder.wsId ?? workspace.id;
  const result = useResource<Changes>(
    gitUrl(fileQuery(owner), folder.path || "."),
    owner === workspace.id ? workspace.git?.dirty : undefined,
  );
  const changes = result && "value" in result ? result.value : undefined;
  const [changedPath, select] = useState<string>();
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const changed = changes?.files.find((f) => f.path === changedPath);
  const root = useMemo(() => (changes ? changeTree(changes.files) : undefined), [changes]);
  const pickRoot = (next: FileRoot) => {
    setRootId(next.wsId ?? workspace.id);
    select(undefined);
    setFolded(new Set());
  };

  return (
    <div className="wb-file-explorer" data-preview={!!changed}>
      <div className="wb-file-tree" role="group" aria-label="Changed files">
        <div className="wb-file-bar">
          <RootPicker roots={roots} selected={folder} onSelect={pickRoot} />
          {changes && (
            <span className="wb-change-base">
              {changes.base ? `Against ${changes.base}` : "Not committed"} · {changes.files.length}{" "}
              {changes.files.length === 1 ? "file" : "files"}
            </span>
          )}
          {changes && <ChangeCount {...changeTotals(changes.files)} />}
        </div>
        {!result && (
          <p className="file-note" role="status">
            Loading…
          </p>
        )}
        {result && "error" in result && (
          <p className="file-note file-error" role="alert">
            {result.error}
          </p>
        )}
        {root && (
          <ChangeBranch
            tree={root}
            depth={0}
            selected={changedPath}
            folded={folded}
            onSelect={select}
            onFold={(path) =>
              setFolded((old) => {
                const next = new Set(old);
                if (!next.delete(path)) next.add(path);
                return next;
              })
            }
          />
        )}
        {changes?.files.length === 0 && <p className="file-note">No changes</p>}
        {changes?.truncated && <p className="file-note">Only the first files are listed.</p>}
      </div>
      {changed && changes && (
        <ChangedPreview
          key={`${owner}:${changed.path}`}
          owner={owner}
          dir={folder.path || "."}
          changes={changes}
          changed={changed}
          onOpen={onOpen}
          onAsk={onAsk}
          onBack={() => select(undefined)}
        />
      )}
    </div>
  );
}

function ChangeBranch({
  tree,
  depth,
  selected,
  folded,
  onFold,
  onSelect,
}: {
  tree: ReturnType<typeof changeTree>;
  depth: number;
  selected?: string;
  folded: Set<string>;
  onFold: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const style = { "--wb-file-depth": depth } as CSSProperties;
  return (
    <>
      {tree.dirs.map((branch) => (
        <div key={branch.path}>
          <button
            className="wb-file-row"
            style={style}
            title={branch.path}
            aria-expanded={!folded.has(branch.path)}
            onClick={() => onFold(branch.path)}
          >
            <span className="wb-file-caret">
              <WbIcon name={folded.has(branch.path) ? "chevron" : "chevronDown"} size={12} />
            </span>
            <FileIcon name={branch.path} dir />
            <bdi>{branch.name}</bdi>
          </button>
          {!folded.has(branch.path) && (
            <ChangeBranch
              tree={branch}
              depth={depth + 1}
              selected={selected}
              folded={folded}
              onFold={onFold}
              onSelect={onSelect}
            />
          )}
        </div>
      ))}
      {tree.files.map((file) => (
        <button
          key={file.path}
          className="wb-file-row"
          style={style}
          title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          aria-current={file.path === selected ? "location" : undefined}
          onClick={() => onSelect(file.path)}
        >
          <span className="wb-file-caret" />
          <FileIcon name={file.path} dir={file.path.endsWith("/")} />
          <bdi>{nameOf(file.path)}</bdi>
          <ChangeCount added={file.added} removed={file.removed} />
          <StatusMark status={file.status} />
        </button>
      ))}
    </>
  );
}

export function ChangedPreview({
  owner,
  dir,
  changes,
  changed,
  onOpen,
  onAsk,
  onBack,
}: {
  owner: string;
  dir: string;
  changes: Pick<Changes, "top" | "against">;
  changed: ChangedFile;
  onOpen: (ws: string, path: string) => void;
  onAsk: Quote;
  onBack?: () => void;
}) {
  const query = new URLSearchParams({
    ws: owner,
    dir,
    path: changed.path,
    against: changes.against,
  });
  if (changed.oldPath) query.set("old", changed.oldPath);
  if (changed.status === "untracked") query.set("untracked", "1");
  const result = useResource<FileDiff>(`api/diff/file?${query.toString()}`);
  const diff = result && "value" in result ? result.value : undefined;
  const path = joinPath(folderPath(changes.top), changed.path);
  const [split, setSplit] = useState(false);
  return (
    <div className="wb-file-preview">
      <div className="wb-file-bar">
        {onBack && (
          <button
            className="wb-dock-icon"
            data-wb-file-back=""
            aria-label="All changes"
            title="All changes"
            onClick={onBack}
          >
            <Icon name="up" />
          </button>
        )}
        <bdi className="wb-change-path" title={path}>
          {changed.path}
        </bdi>
        {changed.status !== "deleted" && (
          <button className="wb-dock-button" onClick={() => onOpen(owner, path)}>
            Open
          </button>
        )}
        <div className="diff-mode" role="group" aria-label="Diff layout">
          <button
            type="button"
            className="wb-dock-button"
            aria-pressed={!split}
            onClick={() => setSplit(false)}
          >
            Unified
          </button>
          <button
            type="button"
            className="wb-dock-button"
            aria-pressed={split}
            onClick={() => setSplit(true)}
          >
            Split
          </button>
        </div>
      </div>
      {!result && (
        <p className="file-note" role="status">
          Loading…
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
          <SelectableDiff key={query.toString()} diff={diff} path={path} onAsk={onAsk} />
        ))}
    </div>
  );
}

function SelectableDiff({ diff, path, onAsk }: { diff: FileDiff; path: string; onAsk: Quote }) {
  const selection = useLineSelection();
  const rows = useMemo(() => parseDiff(diff.diff), [diff.diff]);
  const [range, setRange] = useState<[number, number]>();
  const picked = selection.picked;
  const clear = () => {
    setRange(undefined);
    selection.clear();
  };
  return (
    <>
      <div
        className="wb-source"
        role="group"
        aria-label="File diff"
        data-picked={!!selection.manual && !!range}
        style={
          range
            ? ({
                "--wb-first-line": range[0],
                "--wb-line-count": range[1] - range[0] + 1,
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
          selection.choose(Number(row.dataset.row), event.shiftKey, (first, last) => {
            const lines = pickRows(rows.slice(first, last + 1));
            setRange(lines ? [first, last] : undefined);
            return lines;
          });
        }}
      >
        <DiffView diff={diff} lang={languageFor(path)} onPick={selection.pick} />
      </div>
      {picked && (
        <QuoteBar
          picked={picked}
          source={false}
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
  const sections = sessions.filter(
    (workspace) => workspace.archivedAt == null && workspace.agents.some(hasWork),
  );
  return (
    <div className="wb-dock-list">
      {!sections.length && <p className="file-note">No background tasks or wake-ups.</p>}
      {sections.map((workspace) => (
        <section key={workspace.id} className="wb-task-session" aria-label={workspace.name}>
          <h3>{workspace.name}</h3>
          {workspace.agents.filter(hasWork).map((agent) => (
            <div key={agent.id} className="wb-task-agent">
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
  embeddedScreens = true,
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
  embeddedScreens?: boolean;
}) {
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
        <div className="wb-device-path">
          <button className="wb-dock-button" data-wb-device-back="" onClick={back}>
            Devices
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
            Shared folder unavailable. Select an online device to try again.
          </p>
        )}
      </>
    );
  }
  return (
    <div className="wb-dock-list">
      {onSearch && (
        <button className="wb-device-row wb-device-search" onClick={onSearch}>
          <WbIcon name="search" size={14} />
          Search across devices
        </button>
      )}
      {embeddedScreens && (
        <DeviceSurfaces
          outsideHosts={hosts}
          empty={!hosts.length && <p className="file-note">No devices found.</p>}
        />
      )}
      {hosts.map((host) => {
        const name = deviceLabel(host, hosts);
        const online = connected && host.connected;
        const conversations = chats.filter((chat) => chat.hostId === host.id);
        return (
          <section key={host.id} className="wb-device-section" aria-label={name}>
            <div className="wb-device-heading">
              <WbIcon name="hosts" size={14} />
              <strong>{name}</strong>
              {workspace?.hostId === host.id && <span>Current chat</span>}
              <span className="wb-device-status" data-online={online}>
                {online ? "Online" : "Offline"}
              </span>
            </div>
            {embeddedScreens && (
              <DeviceSurfaces
                hostId={host.id}
                workspaceId={
                  workspace?.hostId === host.id && !workspace.archivedAt ? workspace.id : undefined
                }
              />
            )}
            {online && host.taskChat && (
              <div className="wb-device-actions">
                <button
                  className="wb-dock-button"
                  aria-label={`New chat on ${name}`}
                  onClick={() => onStart(host.id, false)}
                >
                  New chat
                </button>
                {worker?.devices.some((device) => device.id === host.id) && (
                  <button
                    className="wb-dock-button"
                    aria-label={`New worker on ${name}`}
                    onClick={() => onStart(host.id, true)}
                  >
                    New worker · {worker.name}
                  </button>
                )}
              </div>
            )}
            {conversations.length > 0 && (
              <details>
                <summary>Other chats ({conversations.length})</summary>
                {conversations.map((chat) => (
                  <button
                    key={chat.id}
                    className="wb-device-row"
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
                  className="wb-device-row"
                  aria-label={`${deviceLabel(share, host.shares ?? [])} read-only`}
                  onClick={() => {
                    setFile({ path: "." });
                    setChoice({ device: host.id, share: share.id, version: share.version });
                  }}
                >
                  <FileIcon name={share.label} dir />
                  <bdi>{deviceLabel(share, host.shares ?? [])}</bdi>
                  <span>read-only</span>
                </button>
              ))}
            {online && !phones.has(host.id) && !host.shares && (
              <p className="file-note">Update this device to share folders.</p>
            )}
            {online && !phones.has(host.id) && host.shares?.length === 0 && (
              <p className="file-note">
                No folders shared. Add a read-only folder under <code>node.shares</code> in this
                device’s <code>config.toml</code>.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
