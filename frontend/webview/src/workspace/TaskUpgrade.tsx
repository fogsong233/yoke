import { useEffect, useRef, useState } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";

export function UpgradeTaskDialog({
  currentName,
  hostId,
  hostConnected = true,
  onListDirs,
  dirSuggestions,
  onUpgrade,
  onClose,
}: {
  currentName: string;
  hostId?: string;
  hostConnected?: boolean;
  onListDirs?: (prefix: string, hostId?: string) => void;
  dirSuggestions?: { hostId?: string; prefix: string; dirs: string[] };
  onUpgrade: (name: string, path?: string) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dirPath, setDirPath] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIdx, setSuggestIdx] = useState(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(debounceRef.current);
      clearTimeout(blurTimerRef.current);
    };
  }, []);

  const requestDirs = (value: string) => {
    clearTimeout(debounceRef.current);
    if (!onListDirs || !hostConnected || !value.trim()) return;
    debounceRef.current = setTimeout(() => onListDirs(value, hostId), 120);
  };

  const suggestions =
    dirPath.trim().length > 0 &&
    dirSuggestions &&
    (!dirSuggestions.hostId || !hostId || dirSuggestions.hostId === hostId) &&
    dirSuggestions.prefix === dirPath
      ? dirSuggestions.dirs
      : [];

  const handlePathChange = (value: string) => {
    setDirPath(value);
    setSuggestOpen(true);
    setSuggestIdx(0);
    requestDirs(value);
  };

  const pickSuggestion = (dir: string) => {
    setDirPath(dir);
    setSuggestIdx(0);
    requestDirs(dir);
  };

  const handlePathKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (!suggestOpen || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSuggestIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSuggestIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      pickSuggestion(suggestions[suggestIdx]);
    } else if (e.key === "Escape") {
      setSuggestOpen(false);
    }
  };

  useDialogKeys(inputRef, () =>
    suggestOpen && suggestions.length > 0 ? setSuggestOpen(false) : onClose(),
  );
  const overlay = useOverlayDismiss(onClose);
  const trimmedPath = dirPath.trim();

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Upgrade to project"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onUpgrade(inputRef.current?.value.trim() || currentName, trimmedPath || undefined);
        }}
      >
        <div className="dialog-title">Upgrade to project</div>
        <p className="dialog-body">
          {trimmedPath
            ? "This conversation becomes the project leader bound to the folder below. Your chat history stays intact and unlocks Files, Git changes, worktrees, and plugins."
            : "This conversation becomes the project leader. New workers can use the shared board and notes. Leave folder blank to keep it folderless, or bind one now."}
        </p>
        <label className="dialog-field">
          <span>Project name</span>
          <input ref={inputRef} defaultValue={currentName} maxLength={160} autoFocus />
        </label>
        <label className="dialog-field path-field">
          <span>Workspace folder (optional)</span>
          <input
            value={dirPath}
            onChange={(e) => handlePathChange(e.target.value)}
            onKeyDown={handlePathKeyDown}
            onFocus={() => {
              clearTimeout(blurTimerRef.current);
              setSuggestOpen(true);
              if (dirPath.trim()) requestDirs(dirPath);
            }}
            onBlur={() => {
              blurTimerRef.current = setTimeout(() => setSuggestOpen(false), 150);
            }}
            placeholder="Leave empty for folderless, or e.g. ~/projects/app"
            autoComplete="off"
            spellCheck={false}
          />
          {suggestOpen && suggestions.length > 0 && (
            <div className="dir-suggest">
              {suggestions.map((dir, i) => (
                <div
                  key={dir}
                  className={`dir-suggest-item ${i === suggestIdx ? "active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickSuggestion(dir);
                  }}
                >
                  {dir}
                </div>
              ))}
            </div>
          )}
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary">
            Upgrade
          </button>
        </div>
      </form>
    </div>
  );
}
