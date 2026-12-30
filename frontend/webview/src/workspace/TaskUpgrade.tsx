import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { AgentInfo } from "../state/useServer";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import { FolderActivity, type FolderSession } from "./FolderActivity";

export function UpgradeTaskDialog({
  currentName,
  agents = [],
  workspaces,
  hostId,
  hostConnected = true,
  onListDirs,
  dirSuggestions,
  onUpgrade,
  onClose,
}: {
  currentName: string;
  agents?: readonly Pick<AgentInfo, "id" | "name">[];
  workspaces: readonly FolderSession[];
  hostId?: string;
  hostConnected?: boolean;
  onListDirs?: (prefix: string, hostId?: string) => void;
  dirSuggestions?: { hostId?: string; prefix: string; dirs: string[] };
  onUpgrade: (name: string, path?: string) => void;
  onClose: () => void;
}) {
  useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dirPath, setDirPath] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIdx, setSuggestIdx] = useState(0);
  const accessKey = [...agents]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => `${a.id}:${a.name}`)
    .join("\0");
  const [reviewedKey, setReviewedKey] = useState(accessKey);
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
  const needsReview = trimmedPath.length > 0 && accessKey !== reviewedKey;
  const canSubmit = hostConnected && !needsReview;

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("upgradeToProject")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit) return;
          onUpgrade(inputRef.current?.value.trim() || currentName, trimmedPath || undefined);
        }}
      >
        <div className="dialog-title">{uiText("upgradeToProject")}</div>
        <p className="dialog-body" aria-live="polite">
          {trimmedPath
            ? uiText("thisChatBecomesTheProjectLeaderAgents")
            : uiText("thisChatBecomesTheProjectLeaderLeave")}
        </p>
        <label className="dialog-field">
          <span>{uiText("projectName")}</span>
          <input ref={inputRef} defaultValue={currentName} maxLength={160} autoFocus />
        </label>
        <label className="dialog-field path-field">
          <span>{uiText("workspaceFolderOptional")}</span>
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
            placeholder={uiText("leaveEmptyForFolderlessOrEG")}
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
        {trimmedPath && agents.length > 0 && (
          <p className="dialog-body">
            {uiText("folderAccessWillBeGrantedTo") + " "}
            {agents.map((a) => a.name).join(", ")}.
          </p>
        )}
        {needsReview && (
          <p className="dialog-body" role="status">
            {uiText("conversationMembersChangedWhileThisDialogWas")}{" "}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setReviewedKey(accessKey)}
            >
              {uiText("confirmUpdatedAccess")}
            </button>
          </p>
        )}
        {hostConnected && hostId && (
          <FolderActivity workspaces={workspaces} hostId={hostId} cwd={trimmedPath} />
        )}
        {!hostConnected && (
          <p className="dialog-body" role="status">
            {uiText("waitingForThisDeviceToReconnect")}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            {uiText("upgrade")}
          </button>
        </div>
      </form>
    </div>
  );
}
