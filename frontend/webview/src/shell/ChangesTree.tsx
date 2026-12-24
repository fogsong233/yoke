import { useMemo, useState } from "react";
import { readSetting, writeSetting } from "../core/settings";
import {
  ChangeCount,
  changeTotals,
  changeTree,
  type ChangeDir,
  type ChangedFile,
  type Changes,
} from "../panels/ChangesView";
import { FileIcon } from "../panels/Icon";
import { WbIcon } from "../themes/workbench/icons";

const key = "agent-team.explorer.changesView";

export function useChangesView() {
  const [mode, setMode] = useState<"tree" | "list">(() =>
    readSetting(key) === "list" ? "list" : "tree",
  );
  return {
    mode,
    toggle() {
      const next = mode === "tree" ? "list" : "tree";
      writeSetting(key, next);
      setMode(next);
    },
  };
}

export function ChangesTree({
  changes,
  mode,
  activePath,
  onOpen,
}: {
  changes: Changes;
  mode: "tree" | "list";
  activePath?: string;
  onOpen: (file: ChangedFile) => void;
}) {
  const tree = useMemo(() => changeTree(changes.files), [changes.files]);
  const totals = changeTotals(changes.files);
  const [closed, setClosed] = useState(new Set<string>());
  function toggle(path: string) {
    setClosed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  function fileRow(file: ChangedFile) {
    const path = file.path.replace(/\/$/, "");
    const split = path.lastIndexOf("/");
    const name = path.slice(split + 1);
    const folder = split >= 0 ? path.slice(0, split) : "";
    return (
      <button
        className="explorer-tree-row"
        type="button"
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        key={file.path}
        aria-current={file.path === activePath ? "location" : undefined}
        onClick={() => onOpen(file)}
      >
        {mode === "tree" && <span className="tree-spacer" />}
        <FileIcon name={name} dir={file.path.endsWith("/")} />
        <span className="explorer-label">
          <span>{name}</span>
          {mode === "list" && folder && <small>{folder}</small>}
        </span>
        <ChangeCount added={file.added} removed={file.removed} />
        <span className={`change-letter ${file.status}`} title={file.status}>
          {file.status[0].toUpperCase()}
        </span>
      </button>
    );
  }

  function branch(dir: ChangeDir) {
    return (
      <>
        {dir.dirs.map((child) => {
          const expanded = !closed.has(child.path);
          return (
            <div key={child.path}>
              <button
                className="explorer-tree-row"
                type="button"
                aria-expanded={expanded}
                onClick={() => toggle(child.path)}
                title={child.path}
              >
                <WbIcon name={expanded ? "chevronDown" : "chevron"} size={12} />
                <FileIcon name={child.name.split("/").at(-1)!} dir />
                <span className="explorer-label">{child.name}</span>
              </button>
              {expanded && <div className="explorer-indent">{branch(child)}</div>}
            </div>
          );
        })}
        {dir.files.map(fileRow)}
      </>
    );
  }

  return (
    <div role="group" aria-label={mode === "tree" ? "Changes tree" : "Changes list"}>
      <div className="explorer-git-summary">
        <WbIcon name="branch" size={14} />
        <span
          className="explorer-label"
          title={changes.base ? `Against ${changes.base}` : undefined}
        >
          {changes.branch ?? "Detached HEAD"}
        </span>
        <ChangeCount {...totals} />
      </div>
      {mode === "tree" ? branch(tree) : changes.files.map(fileRow)}
      {!changes.files.length && <p className="explorer-note">No changes</p>}
      {changes.truncated && <p className="explorer-note">Only the first files are listed.</p>}
    </div>
  );
}
