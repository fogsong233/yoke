import { t as uiText, useLocale } from "../i18n";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { fileTarget, type FileRef } from "../chat/fileRef";
import { fileQuery } from "../core/file-target";
import { fileUrl, gitUrl, joinPath, useResource } from "../panels/fileResources";
import type { FileView } from "../panels/FilesPanel";
import type { Changes } from "../panels/ChangesView";
import { Icon } from "../ui/icons";
import { Dialog } from "../ui/overlays";
import { isTemporary } from "../core/catalog";
import type { ReactNode } from "react";
import type { PanelName } from "../layout/content";
import type { StudioProps } from "./types";

export type QuickCommand = {
  id: string;
  title: string;
  icon: string;
  panel?: PanelName;
  disabled?: boolean;
  hint?: string;
  keywords?: string;
  run: () => void;
};

type Entry = QuickCommand & { group: string; open?: boolean; offline?: boolean };

function score(text: string, query: string) {
  const at = text.indexOf(query);
  if (at >= 0) return at === 0 ? 0 : at + 1;
  let index = -1;
  for (const char of query) {
    index = text.indexOf(char, index + 1);
    if (index < 0) return Infinity;
  }
  return 100 + index;
}

function filtered(entries: Entry[], query: string) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return entries
    .filter((item) => !item.disabled)
    .map((item) => ({
      item,
      rank: words.reduce(
        (sum, word) =>
          sum +
          Math.min(
            score(item.title.toLowerCase(), word),
            score(`${item.hint ?? ""} ${item.keywords ?? ""}`.toLowerCase(), word) + 12,
          ),
        0,
      ),
    }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 60)
    .map(({ item }) => item);
}

export function QuickOpen({
  controllers: { session, tree },
  server,
  commands,
  panelIcon,
  openIds,
  siblingFiles,
  onOpenWorkspace,
  onOpenFile,
  onClose,
  initialHistory = false,
}: StudioProps & {
  commands: QuickCommand[];
  panelIcon?: (panel: PanelName) => ReactNode;
  openIds: readonly string[];
  siblingFiles: readonly string[];
  onOpenWorkspace: (id: string) => void;
  onOpenFile: (ref: FileRef) => void;
  onClose: () => void;
  initialHistory?: boolean;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  const [history, showHistory] = useState(initialHistory);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const option = useRef<HTMLButtonElement>(null);
  const list = useId();
  const ws = session.activeWs;
  const fileScope =
    !history &&
    ws &&
    !ws.task &&
    server.connected &&
    !session.missingDevice &&
    session.device?.connected !== false
      ? ws
      : undefined;
  const target = fileTarget(query.trim().replaceAll("\\", "/"));
  const folder = target.path.slice(0, Math.max(0, target.path.lastIndexOf("/"))) || ".";
  const scope = fileScope ? fileQuery(fileScope.id) : undefined;
  const directory = useResource<FileView>(
    scope ? fileUrl(scope, folder) : undefined,
    server.connectionGeneration,
  );
  const changes = useResource<Changes>(
    scope && fileScope?.git && query ? gitUrl(scope, fileScope.cwd) : undefined,
    fileScope?.git?.dirty,
  );
  const view = directory && "value" in directory ? directory.value : undefined;
  const files = new Set([
    ...siblingFiles,
    ...(changes && "value" in changes ? changes.value.files.map((file) => file.path) : []),
    ...(view?.kind === "dir"
      ? view.entries.filter((entry) => !entry.dir).map((entry) => joinPath(folder, entry.name))
      : []),
  ]);

  const openSet = new Set(openIds);
  const byHost = new Map(server.hosts.map((host) => [host.id, host]));
  const destinations: Entry[] = session.sortedWorkspaces.map((entry) => ({
    id: JSON.stringify(["workspace", entry.id]),
    title: entry.name,
    group: isTemporary(entry) ? uiText("chats") : uiText("workspaces"),
    icon: entry.view?.mode === "standalone" ? "view" : "chat",
    open: openSet.has(entry.id),
    offline:
      !server.connected ||
      byHost.get(entry.hostId)?.connected === false ||
      (!byHost.has(entry.hostId) && entry.hostId !== "local"),
    hint: entry.cwd || byHost.get(entry.hostId)?.label || entry.hostId,
    keywords: entry.archivedAt != null ? uiText("archived3") : undefined,
    run: () => onOpenWorkspace(entry.id),
  }));

  const startHistory: Entry = {
    id: "search-history",
    group: uiText("commands"),
    title: uiText("searchMessageHistory"),
    icon: "search",
    run: () => {
      tree.setSearchQuery(query);
      setIndex(0);
      showHistory(true);
    },
  };
  const fileEntries = fileScope
    ? Array.from(files, (path): Entry => ({
        id: JSON.stringify(["file", path]),
        group: uiText("files2"),
        title: path.split("/").at(-1) || path,
        hint: path,
        icon: "files",
        run: () =>
          onOpenFile({
            path,
            ...(target.line ? { line: target.line, endLine: target.endLine } : {}),
          }),
      }))
    : [];

  const typedPath: Entry[] =
    fileScope &&
    query.trim() &&
    /[/.:]/.test(query) &&
    !/\s/.test(query.trim()) &&
    !files.has(target.path)
      ? [
          {
            id: "file-path",
            group: uiText("files2"),
            title: uiText("openFileByPath"),
            hint: query.trim(),
            keywords: query,
            icon: "files",
            run: () => onOpenFile(target),
          },
        ]
      : [];
  const entries = history
    ? (tree.searchHits ?? []).map((hit): Entry => ({
        id: JSON.stringify([hit.workspaceId, hit.messageId]),
        group: uiText("messages"),
        title: hit.snippet,
        hint: hit.workspaceName,
        icon: "chat",
        run: () => tree.openSearchHit(hit.workspaceId, hit.messageId),
      }))
    : filtered(
        [
          ...commands.map((command): Entry => ({ ...command, group: uiText("commands") })),
          startHistory,
          ...destinations,
          ...fileEntries,
          ...typedPath,
        ],
        target.line ? target.path : query,
      );
  const active = Math.min(index, entries.length - 1);
  useLayoutEffect(() => {
    option.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function activate(entry: Entry) {
    if (entry !== startHistory) onClose();
    entry.run();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !entries.length) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((active + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length);
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      activate(entries[active]);
    }
  }

  return (
    <Dialog
      label={history ? uiText("searchMessageHistory") : uiText("quickOpen")}
      className="quick-open"
      initialFocus={input}
      onClose={onClose}
    >
      <div className="quick-open-input">
        {history ? (
          <button
            className="icon-button"
            aria-label={uiText("backToQuickOpen")}
            type="button"
            onClick={() => {
              showHistory(false);
              input.current?.focus();
            }}
          >
            <Icon name="back" size={14} />
          </button>
        ) : (
          <Icon name="search" />
        )}
        <input
          ref={input}
          value={history ? tree.searchQuery : query}
          onChange={(event) => {
            (history ? tree.setSearchQuery : setQuery)(event.target.value);
            setIndex(0);
          }}
          placeholder={
            history ? uiText("searchMessageHistory2") : uiText("jumpToAWorkspaceChatFileOr")
          }
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-label={
            history ? uiText("searchMessages") : uiText("searchWorkspacesChatsFilesAndCommands")
          }
          aria-expanded="true"
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={active < 0 ? undefined : `${list}-${active}`}
          onKeyDown={onKeyDown}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="quick-open-list" id={list} role="listbox" aria-label={uiText("results")}>
        {entries.map((entry, i) => (
          <div key={entry.id} role="presentation">
            {entries[i - 1]?.group !== entry.group && (
              <div className="quick-open-group" aria-hidden="true">
                {entry.group}
              </div>
            )}
            <button
              className="quick-open-item"
              id={`${list}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
              ref={active === i ? option : undefined}
              aria-selected={active === i}
              aria-label={[
                entry.title,
                entry.open && uiText("open"),
                entry.offline && uiText("offline4"),
                entry.hint,
              ]
                .filter(Boolean)
                .join(" · ")}
              data-offline={entry.offline || undefined}
              onPointerMove={() => setIndex(i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => activate(entry)}
            >
              {(entry.panel ? panelIcon?.(entry.panel) : null) ?? (
                <Icon name={entry.icon} size={16} />
              )}
              <span className="clip">{entry.title}</span>
              {entry.open && <span className="live-dot" title={uiText("open")} />}
              {entry.hint && (
                <span className="quick-open-hint" title={entry.hint}>
                  {entry.hint}
                </span>
              )}
            </button>
          </div>
        ))}
        {!entries.length && (
          <p className="panel-note" role="status">
            {history && tree.searchQuery && !tree.searchHits
              ? uiText("searching")
              : uiText("noResults")}
          </p>
        )}
      </div>
      <footer className="quick-open-footer">
        <span>
          <kbd>↑↓</kbd>
          {" " + uiText("navigate")}
        </span>
        <span>
          <kbd>Enter</kbd>
          {" " + uiText("open")}
        </span>
        <span>
          <kbd>Ctrl K</kbd>
          {" " + uiText("toggle")}
        </span>
      </footer>
    </Dialog>
  );
}
