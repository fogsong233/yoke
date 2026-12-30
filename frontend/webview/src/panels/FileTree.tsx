import { t as uiText, useLocale } from "../i18n";
import {
  useEffect,
  useImperativeHandle,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { folderPath } from "../core/file-path";
import { Icon } from "../ui/icons";
import {
  fileUrl,
  getResource,
  joinPath,
  type TreeHandle,
  type TreeRevision,
} from "./fileResources";
import type { FileView } from "./FilesPanel";
import { FileIcon } from "./Icon";
import { useTreeState } from "./TreeProvider";
import "./trees.css";

const MAX_COMPACT_LEVELS = 24;

interface TreeProps {
  query: string;
  root?: string;
  revision: TreeRevision;
  online?: boolean;
  activePath?: string;
  onOpen: (path: string) => void;
  onDrag?: (event: PointerEvent, path: string) => void;
  ref?: Ref<TreeHandle>;
  filter?: string;
}

function DirectoryRequest({
  tree,
  query,
  path,
  revision,
  compact,
}: Pick<TreeProps, "query" | "revision"> & {
  tree: ReturnType<typeof useTreeState>;
  path: string;
  compact: boolean;
}) {
  useEffect(() => {
    const controller = new AbortController();
    void getResource<FileView>(fileUrl(query, path), controller.signal).then((result) => {
      if (!controller.signal.aborted) tree.folder(path, result, compact);
    });
    return () => controller.abort();
  }, [tree, query, path, revision, compact]);
  return null;
}

export function FileTree({
  query,
  root = ".",
  revision,
  online = true,
  activePath,
  onOpen,
  onDrag,
  ref,
  filter,
}: TreeProps) {
  useLocale();
  const base = folderPath(root);
  const tree = useTreeState(query, base);
  const selected = activePath && folderPath(activePath);
  const search = filter?.trim().toLowerCase();
  useImperativeHandle(
    ref,
    () => ({
      hasExpanded() {
        const root = tree.directories.get(base);
        return (
          !!root &&
          "value" in root &&
          root.value.entries.some(
            (entry) => entry.dir && tree.expanded.has(joinPath(base, entry.name)),
          )
        );
      },
      expandAll() {
        for (const [path, result] of tree.directories) {
          if ("error" in result) continue;
          for (const entry of result.value.entries)
            if (entry.dir) tree.expanded.add(joinPath(path, entry.name));
        }
        tree.changed();
      },
      collapseAll() {
        tree.expanded.clear();
        tree.changed();
      },
    }),
    [tree, base],
  );

  const requests: ReactNode[] = [];
  const rows: ReactNode[] = [];

  function directory(path: string, compact = false) {
    if (online)
      requests.push(
        <DirectoryRequest
          key={path}
          tree={tree}
          query={query}
          path={path}
          revision={revision}
          compact={compact}
        />,
      );
    return tree.directories.get(path);
  }

  function visit(path: string, result: ReturnType<typeof directory>, depth: number) {
    if (!result || "error" in result) {
      rows.push(
        <p key={joinPath(path, ".")} className="tree-note" role="status">
          {result?.error ?? (online ? uiText("loading") : uiText("deviceOffline"))}
        </p>,
      );
      return;
    }
    const { entries, truncated } = result.value;
    const style = { "--depth": depth } as CSSProperties;
    for (const entry of entries) {
      const file = joinPath(path, entry.name);
      if (!entry.dir) {
        if (search && !file.toLowerCase().includes(search)) continue;
        rows.push(
          <button
            key={file}
            className="tree-row"
            type="button"
            style={style}
            title={file}
            aria-current={selected === file ? "location" : undefined}
            onClick={() => onOpen(file)}
            onPointerDown={onDrag && ((event) => onDrag(event, file))}
          >
            <FileIcon name={entry.name} />
            <span className="tree-label">{entry.name}</span>
          </button>,
        );
        continue;
      }
      const expanded = tree.expanded.has(file);
      let child = file;
      const labels = [entry.name];
      let folder = expanded ? directory(child, true) : undefined;
      while (
        folder &&
        "value" in folder &&
        labels.length < MAX_COMPACT_LEVELS &&
        tree.compact.has(child)
      ) {
        const { entries, truncated } = folder.value;
        if (truncated || entries.length !== 1 || !entries[0].dir) break;
        const next = joinPath(child, entries[0].name);
        if (!tree.expanded.has(next)) break;
        child = next;
        labels.push(entries[0].name);
        folder = directory(child, labels.length < MAX_COMPACT_LEVELS);
      }
      const index = rows.length;
      rows.push(
        <button
          key={file}
          className="tree-row"
          type="button"
          style={style}
          title={child}
          aria-expanded={expanded}
          onClick={() => tree.toggle(tree.expanded, file)}
        >
          <Icon name={expanded ? "chevronDown" : "chevron"} size={13} />
          <Icon name="folder" size={16} />
          <span className="tree-label">{labels.join(" / ")}</span>
        </button>,
      );
      if (expanded) visit(child, folder, depth + 1);
      if (search && rows.length === index + 1 && !child.toLowerCase().includes(search))
        rows.length = index;
    }
    if (!entries.length || truncated)
      rows.push(
        <p key={joinPath(path, ".")} className="tree-note">
          {truncated ? uiText("onlyTheFirstEntriesAreListed") : uiText("emptyFolder")}
        </p>,
      );
  }

  visit(base, directory(base), 0);
  return (
    <div className="resource-tree" role="group" aria-label={uiText("filesTree")}>
      {requests}
      {rows}
      {!rows.length && search && <p className="tree-note">{uiText("noMatchingFiles")}</p>}
    </div>
  );
}
