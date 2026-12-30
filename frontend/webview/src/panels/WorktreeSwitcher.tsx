import { t as uiText, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import type { Workspace, WorktreeEntry } from "../state/useServer";
import { Icon } from "../ui/icons";
function folderName(cwd: string) {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? (cwd || ".");
}

export function WorktreeSwitcher({
  workspace,
  showBranch = true,
  connected,
  worktrees,
  dirSuggestions,
  onListWorktrees,
  onListDirs,
  onSelectCwd,
}: {
  workspace: Workspace;
  showBranch?: boolean;
  connected: boolean;
  worktrees?: WorktreeEntry[];
  dirSuggestions: { hostId?: string; prefix: string; dirs: string[] };
  onListWorktrees: () => void;
  onListDirs: (prefix: string) => void;
  onSelectCwd: (path: string) => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [customPath, setCustomPath] = useState("");
  const currentName = folderName(workspace.cwd);

  useEffect(() => {
    setOpen(false);
    setCustomPath("");
  }, [workspace.id, workspace.cwd]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && connected) onListWorktrees();
  }

  function submitCustom(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    onSelectCwd(trimmed);
    setOpen(false);
    setCustomPath("");
  }

  const dirs =
    dirSuggestions.hostId === workspace.hostId &&
    customPath.trim() &&
    dirSuggestions.prefix === customPath
      ? dirSuggestions.dirs.slice(0, 8)
      : [];

  return (
    <div className="cwd-wrap">
      <button
        type="button"
        className="cwd-bar"
        aria-expanded={open}
        aria-label={uiText("switchWorkingDirectory")}
        title={workspace.cwd || workspace.name}
        disabled={!connected}
        onClick={toggle}
      >
        <Icon name="folder" size={13} />
        <span className="cwd-name">{currentName}</span>
        {showBranch && workspace.git?.branch && (
          <span className="cwd-branch">
            <Icon name="branch" size={11} />
            <span>{workspace.git.branch}</span>
          </span>
        )}
        <Icon name={open ? "chevronDown" : "chevron"} size={12} />
      </button>
      {open && (
        <div className="cwd-menu" role="region" aria-label={uiText("workingDirectories")}>
          <div className="cwd-full" title={workspace.cwd}>
            {workspace.cwd}
          </div>
          {worktrees && worktrees.length > 0 && (
            <div className="cwd-list">
              {worktrees.map((wt) => (
                <button
                  key={wt.path}
                  type="button"
                  className="cwd-item"
                  data-current={wt.current}
                  title={wt.path}
                  onClick={() => {
                    if (!wt.current) onSelectCwd(wt.path);
                    setOpen(false);
                  }}
                >
                  <span className="cwd-item-head">
                    <span className="cwd-item-name">{folderName(wt.path)}</span>
                    {wt.branch && <span className="cwd-item-branch">{wt.branch}</span>}
                    {wt.dirty > 0 && (
                      <span
                        className="cwd-item-dirty"
                        title={uiText("parameterChanged", { arg1: wt.dirty })}
                      >
                        •{wt.dirty}
                      </span>
                    )}
                  </span>
                  <small className="cwd-item-path">{wt.path}</small>
                </button>
              ))}
            </div>
          )}
          <form className="cwd-form" onSubmit={submitCustom}>
            <input
              type="text"
              className="cwd-input"
              value={customPath}
              placeholder={uiText("switchToPath")}
              aria-label={uiText("workingDirectoryPath")}
              onChange={(e) => {
                const next = e.target.value;
                setCustomPath(next);
                if (next.trim() && connected) onListDirs(next);
              }}
            />
            <button type="submit" className="text-button" disabled={!customPath.trim()}>
              {uiText("switch")}
            </button>
          </form>
          {dirs.length > 0 && (
            <div className="cwd-suggestions">
              {dirs.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="cwd-suggestion"
                  title={d}
                  onClick={() => {
                    setCustomPath(d);
                    if (connected) onListDirs(d);
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
