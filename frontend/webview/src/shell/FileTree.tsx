import { useEffect, useState } from "react";
import { fileUrl, getResource, joinPath, type Resource } from "../panels/fileResources";
import { FileIcon } from "../panels/Icon";
import type { FileView } from "../panels/FilesPanel";
import { WbIcon } from "../themes/workbench/icons";

type Folder = Extract<FileView, { kind: "dir" }>;
type FolderResult = Resource<{ label: string; path: string; directory: Folder }>;

async function loadFolder(
  query: string,
  path: string,
  name: string,
  signal: AbortSignal,
): Promise<FolderResult> {
  let label = name;
  let current = path;
  let result = await getResource<FileView>(fileUrl(query, current), signal);
  if ("error" in result) return result;
  while (result.value.kind === "dir") {
    const directory = result.value;
    const only = directory.entries[0];
    if (!name || directory.truncated || directory.entries.length !== 1 || !only?.dir)
      return { value: { label, path: current, directory } };
    const next = joinPath(current, only.name);
    const child = await getResource<FileView>(fileUrl(query, next), signal);
    if ("error" in child || child.value.path === directory.path)
      return { value: { label, path: current, directory } };
    current = next;
    label += "/" + only.name;
    result = child;
  }
  return { error: "Folder unavailable." };
}

type TreeProps = {
  query: string;
  revision: string;
  activePath?: string;
  onOpen: (path: string) => void;
};

export function FileTree(props: TreeProps) {
  return (
    <div role="group" aria-label="Files tree">
      <Branch {...props} name="" path="." />
    </div>
  );
}

function Branch({ name, path, ...props }: TreeProps & { name: string; path: string }) {
  const { query, revision, activePath, onOpen } = props;
  const root = !name;
  const [expanded, setExpanded] = useState(root);
  const [state, setState] = useState<{ revision: string; query: string; result: FolderResult }>();
  const result = state?.revision === revision && state.query === query ? state.result : undefined;
  useEffect(() => {
    if (!expanded || result) return;
    const controller = new AbortController();
    const store = (result: FolderResult) => {
      if (!controller.signal.aborted) setState({ revision, query, result });
    };
    void loadFolder(query, path, name, controller.signal).then(store, (error: unknown) => {
      store({ error: error instanceof Error ? error.message : String(error) });
    });
    return () => controller.abort();
  }, [expanded, name, path, query, result, revision]);

  const entry = result && "value" in result ? result.value : undefined;
  return (
    <>
      {!root && (
        <button
          className="explorer-tree-row"
          type="button"
          aria-expanded={expanded}
          title={entry?.path ?? path}
          onClick={() => setExpanded(!expanded)}
        >
          <WbIcon name={expanded ? "chevronDown" : "chevron"} size={12} />
          <FileIcon name={entry?.path.split("/").at(-1) ?? name} dir />
          <span className="explorer-label">{entry?.label || name}</span>
        </button>
      )}
      {expanded && (
        <div className={root ? undefined : "explorer-indent"}>
          {!entry && (
            <p className="explorer-note" role="status">
              {result && "error" in result ? result.error : "Loading…"}
            </p>
          )}
          {entry?.directory.entries.map((child) => {
            const file = joinPath(entry.path, child.name);
            return child.dir ? (
              <Branch {...props} key={file} name={child.name} path={file} />
            ) : (
              <button
                key={file}
                type="button"
                className="explorer-tree-row"
                title={file}
                aria-current={file === activePath ? "location" : undefined}
                onClick={() => onOpen(file)}
              >
                <span className="tree-spacer" />
                <FileIcon name={child.name} />
                <span className="explorer-label">{child.name}</span>
              </button>
            );
          })}
          {entry?.directory.entries.length === 0 && <p className="explorer-note">Empty folder</p>}
          {entry?.directory.truncated && (
            <p className="explorer-note">Only the first entries are listed.</p>
          )}
        </div>
      )}
    </>
  );
}
