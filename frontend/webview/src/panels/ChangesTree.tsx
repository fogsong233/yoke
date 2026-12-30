import { t as uiText, useLocale } from "../i18n";
import {
  useImperativeHandle,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { readSetting, writeSetting } from "../core/settings";
import { Icon } from "../ui/icons";
import {
  ChangeCount,
  LETTER,
  changePath,
  changeTotals,
  useChangeTree,
  mergeChanges,
  type ChangeDir,
  type ChangedFile,
  type Changes,
} from "./ChangesView";
import { gitUrl, useResource, type TreeHandle, type TreeRevision } from "./fileResources";
import { FileIcon } from "./Icon";
import { useTreeState } from "./TreeProvider";
import "./trees.css";

const setting = "studio.changesView";
const statusLabels = {
  added: "gitAdded",
  modified: "gitModified",
  deleted: "gitDeleted",
  renamed: "gitRenamed",
  untracked: "gitUntracked",
} as const;

export function useChangesView() {
  const [mode, setMode] = useState<"tree" | "list">(() =>
    readSetting(setting) === "list" ? "list" : "tree",
  );
  return {
    mode,
    toggle: () => {
      const next = mode === "tree" ? "list" : "tree";
      writeSetting(setting, next);
      setMode(next);
    },
  };
}

interface Common {
  mode: "tree" | "list";
  activePath?: string;
  filter?: string;
  ref?: Ref<TreeHandle>;
}

export function ChangesPanel({
  query,
  dir,
  revision,
  online,
  onOpen,
  ...props
}: Common & {
  query: string;
  dir: string;
  revision: TreeRevision;
  online: boolean;
  onOpen: (changes: Changes, file: ChangedFile) => void;
}) {
  useLocale();
  const tree = useTreeState(query, dir);
  const result = useResource<Changes>(gitUrl(query, dir), revision, {
    online,
    cache: tree.changes,
    merge: mergeChanges,
  });
  if (!result || "error" in result)
    return (
      <p className="tree-note" role="status">
        {result?.error ?? (online ? uiText("loadingChanges") : uiText("deviceOffline"))}
      </p>
    );
  return (
    <ChangesTree
      {...props}
      changes={result.value}
      onOpen={(file) => onOpen(result.value, file)}
      state={tree}
    />
  );
}

export function ChangesTree({
  changes,
  mode,
  activePath,
  onOpen,
  ref,
  filter,
  state: tree,
}: Common & {
  changes: Changes;
  onOpen: (file: ChangedFile) => void;
  state: ReturnType<typeof useTreeState>;
}) {
  useLocale();
  const { tree: branch, visible } = useChangeTree(changes.files, tree.folded);
  const totals = useMemo(() => changeTotals(changes.files), [changes.files]);
  const search = filter?.trim().toLowerCase();
  const rows: ReactNode[] = [];

  useImperativeHandle(
    ref,
    () => ({
      hasExpanded: () => branch.dirs.some((child) => !tree.folded.has(child.anchor)),
      expandAll() {
        tree.folded.clear();
        tree.changed();
      },
      collapseAll() {
        function close(dir: ChangeDir) {
          for (const child of dir.dirs) {
            tree.folded.add(child.anchor);
            close(child);
          }
        }
        close(branch);
        tree.changed();
      },
    }),
    [branch, tree],
  );

  function fileRow(file: ChangedFile, depth: number) {
    if (search && !file.path.toLowerCase().includes(search)) return;
    const { name, dir, folders } = changePath(file.path);
    rows.push(
      <button
        className="tree-row"
        type="button"
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        key={file.path}
        style={{ "--depth": depth } as CSSProperties}
        aria-current={file.path === activePath ? "location" : undefined}
        onClick={() => onOpen(file)}
      >
        <FileIcon name={name} dir={dir} />
        <span className="tree-label">
          <span>{name}</span>
          {mode === "list" && folders.length > 0 && <small>{folders.join("/")}</small>}
        </span>
        <ChangeCount added={file.added} removed={file.removed} />
        <span
          className="tree-status"
          data-status={file.status}
          title={uiText(statusLabels[file.status])}
        >
          {LETTER[file.status]}
        </span>
      </button>,
    );
  }

  function walk(dir: ChangeDir, depth: number) {
    for (const child of dir.dirs) {
      visible.add(child.anchor);
      const expanded = !!search || !tree.folded.has(child.anchor);
      const index = rows.length;
      rows.push(
        <button
          className="tree-row"
          type="button"
          key={child.anchor}
          style={{ "--depth": depth } as CSSProperties}
          aria-expanded={expanded}
          onClick={() => tree.toggle(tree.folded, child.anchor)}
          title={child.path}
        >
          <Icon name={expanded ? "chevronDown" : "chevron"} size={12} />
          <Icon name="folder" size={14} />
          <span className="tree-label">{child.name}</span>
        </button>,
      );
      if (expanded) walk(child, depth + 1);
      if (search && rows.length === index + 1) rows.length = index;
    }
    for (const file of dir.files) fileRow(file, depth);
  }
  if (mode === "tree") walk(branch, 0);
  else for (const file of changes.files) fileRow(file, 0);

  return (
    <div
      className="resource-tree"
      role="group"
      aria-label={mode === "tree" ? uiText("changesTree") : uiText("changesList")}
    >
      <div className="tree-summary">
        <Icon name="branch" size={14} />
        <span
          className="tree-label"
          title={changes.base ? uiText("againstParameter", { arg1: changes.base }) : undefined}
        >
          {changes.branch ?? uiText("detachedHead")}
        </span>
        <ChangeCount {...totals} />
      </div>
      {rows}
      {!rows.length && (
        <p className="tree-note">{search ? uiText("noMatchingFiles") : uiText("noChanges")}</p>
      )}
      {changes.truncated && <p className="tree-note">{uiText("onlyTheFirstFilesAreListed")}</p>}
    </div>
  );
}
