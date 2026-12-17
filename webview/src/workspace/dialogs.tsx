import { deviceLabel } from "../core/device-label";
import { useTransient } from "../core/navigation";
import { ThemeSprite } from "../ui/widgets";
import { SheetHandle, useSheetDismiss } from "../ui/Sheet";
import { useState, useRef, useEffect, type RefObject } from "react";
import { EffortSelect, effortOf } from "./EffortSelect";
import { ModelPicker, defaultModelId } from "./ModelPicker";
import type { AgentPreset, ModelOption, HostInfo } from "../state/useServer";
import { isImageAvatar } from "./avatar";
import { FolderActivity, type FolderSession } from "./FolderActivity";

// Only dismiss on clicks that started on the backdrop itself (never after a
// drag out of an input or a click that first closes a nested popover).
export function useOverlayDismiss(onClose: () => void, blocked = false) {
  const ignoreRef = useRef(false);
  return {
    onMouseDown: (e: React.MouseEvent) => {
      ignoreRef.current = e.target !== e.currentTarget || blocked;
    },
    onClick: (e: React.MouseEvent) => {
      const ignore = ignoreRef.current;
      ignoreRef.current = false;
      if (!ignore && e.target === e.currentTarget) onClose();
    },
  };
}

// Small modal confirmation used for destructive actions (purging archived
// workspaces). Enter confirms, Escape cancels.
export function ConfirmDialog({
  title,
  body,
  confirmLabel = "Confirm",
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useTransient(onClose);
  useDialogKeys(confirmRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div className="dialog dialog-confirm" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-title">{title}</div>
        <p className="dialog-body">{body}</p>
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={danger ? "btn-danger" : "btn-primary"}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// Focus moves into the dialog, and Escape closes it. Parents pass fresh
// closures on every render (each stream frame); re-running the effect would
// pull focus back. Capture phase, and marked handled: what is behind the
// dialog (the board, a side panel) must not take the same Escape as its own.
export function useDialogKeys(focus: RefObject<HTMLElement | null>, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    focus.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const sheet = focus.current;
        if (!sheet?.matches(".ui-sheet") || !sheet.contains(document.activeElement)) return;
        const controls = Array.from(
          sheet.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]"),
        ).filter(
          (el) =>
            el.tabIndex >= 0 &&
            !el.matches(":disabled,input[type=hidden]") &&
            !el.closest("[hidden],[inert]"),
        );
        const first = controls[0] ?? sheet;
        const last = controls.at(-1) ?? sheet;
        if (
          document.activeElement === (e.shiftKey ? first : last) ||
          (e.shiftKey && document.activeElement === sheet)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [focus]);
}

export function AddAgentDialog({
  expressive,
  presets,
  models,
  accounts,
  onClose: close,
  onAdd,
}: {
  expressive?: boolean;
  presets: AgentPreset[];
  models: ModelOption[];
  accounts: string[];
  onClose: () => void;
  onAdd: (
    name: string,
    model: string,
    avatar: string,
    color: string,
    account?: string,
    effort?: string,
  ) => void;
}) {
  const [selectedPreset, setSelectedPreset] = useState(0);
  const [model, setModel] = useState(() => defaultModelId(models));
  const [modelOpen, setModelOpen] = useState(false);
  // "" for the model's default; kept across models that have the level.
  const [effort, setEffort] = useState("");
  const chooseModel = (next: string) => {
    setModel(next);
    if (!effortOf(models, next).levels.includes(effort)) setEffort("");
  };
  const [customName, setCustomName] = useState("");
  const [account, setAccount] = useState("");

  const preset = presets[selectedPreset];
  // Accounts are Claude logins; another backend's agent runs on its own.
  const onAccount = models.find((m) => m.id === model)?.backend === "claude";
  const finalName = customName || preset?.name || "Agent";
  const nameRef = useRef<HTMLInputElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const onClose = useSheetDismiss(sheetRef, close, expressive ?? false);
  useTransient(() => setModelOpen(false), modelOpen);
  useDialogKeys(expressive ? sheetRef : nameRef, () =>
    modelOpen ? setModelOpen(false) : onClose(),
  );
  const overlay = useOverlayDismiss(onClose, modelOpen);

  const Preset = expressive ? "button" : "div";
  const fields = (
    <>
      <div className="preset-grid">
        {presets.map((p, i) => (
          <Preset
            aria-label={expressive ? p.name : undefined}
            aria-pressed={expressive ? i === selectedPreset : undefined}
            key={p.name}
            className={`preset-item ${i === selectedPreset ? "selected" : ""}`}
            onClick={() => {
              setSelectedPreset(i);
              setCustomName("");
            }}
          >
            {expressive ? (
              <ThemeSprite agent={p} size={36} />
            ) : (
              <span
                className="agent-avatar"
                style={{
                  width: 36,
                  height: 36,
                  background: isImageAvatar(p.avatar) ? "transparent" : p.color,
                  fontSize: 18,
                }}
              >
                {isImageAvatar(p.avatar) ? (
                  <img
                    src={p.avatar}
                    alt={p.name}
                    style={{ width: 36, height: 36, borderRadius: "50%", objectFit: "cover" }}
                  />
                ) : (
                  p.avatar
                )}
              </span>
            )}
            <span>{p.name}</span>
          </Preset>
        ))}
      </div>
      <label className="dialog-field">
        <span>Name (or use preset)</span>
        <input
          ref={nameRef}
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder={preset?.name}
        />
      </label>
      <div className="dialog-field">
        <span>Model</span>
        <ModelPicker
          models={models}
          value={model}
          open={modelOpen}
          onOpenChange={setModelOpen}
          onChange={chooseModel}
        />
      </div>
      {effortOf(models, model).levels.length > 0 && (
        <label className="dialog-field">
          <span>Effort</span>
          <EffortSelect
            {...effortOf(models, model)}
            value={effort}
            onChange={setEffort}
            label="Reasoning effort"
            fresh
          />
        </label>
      )}
      {accounts.length > 0 && onAccount && (
        <label className="dialog-field">
          <span>Account</span>
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">local (default)</option>
            {accounts.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        ref={sheetRef}
        role={expressive ? "dialog" : undefined}
        aria-modal={expressive || undefined}
        aria-label={expressive ? "Add Agent" : undefined}
        tabIndex={expressive ? -1 : undefined}
        className={expressive ? "dialog ui-sheet ui-add-agent" : "dialog"}
        onClick={(e) => e.stopPropagation()}
      >
        {expressive ? (
          <>
            <SheetHandle title="Add Agent" close={onClose} />
            <div className="ui-scroll">{fields}</div>
          </>
        ) : (
          <>
            <div className="dialog-title">Add Agent</div>
            {fields}
          </>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (sheetRef.current?.inert) return;
              onAdd(
                finalName,
                model,
                preset?.avatar ?? "🤖",
                preset?.color ?? "#888",
                (onAccount && account) || undefined,
                effort || undefined,
              );
              onClose();
            }}
          >
            Add
          </button>
        </div>
      </div>
    </div>
  );
}

// A workspace is just a name plus a directory, a session of that folder's
// project (the server brings the project and its lead the first time). The
// path field completes directories live against the server (shell-style
// tab completion).
export function CreateWorkspaceDialog({
  hosts,
  onClose,
  onCreate,
  onListDirs,
  dirSuggestions,
  initialPath,
  projectFolders = [],
  initialHost,
  projectOnly = false,
  workspaces = [],
}: {
  hosts: HostInfo[];
  onClose: () => void;
  onCreate: (name: string, path: string, hostId?: string, projectName?: string) => void;
  onListDirs: (prefix: string, hostId?: string) => void;
  dirSuggestions: { hostId?: string; prefix: string; dirs: string[] };
  initialPath?: string;
  // Where the projects work (their repositories and worktrees): a folder
  // outside them all starts a project, which can be named here.
  projectFolders?: (string | { hostId: string; cwd: string })[];
  initialHost?: string;
  projectOnly?: boolean;
  workspaces?: readonly FolderSession[];
}) {
  const [name, setName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [dirPath, setDirPath] = useState(initialPath ?? "~/");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [selected, setHostId] = useState(
    initialHost ?? hosts.find((h) => h.connected)?.id ?? hosts[0]?.id,
  );
  const hostId = selected ?? hosts.find((h) => h.connected)?.id ?? hosts[0]?.id;
  const online = hosts.some((h) => h.id === hostId && h.connected);
  const nameRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    nameRef.current?.focus();
    return () => {
      clearTimeout(debounceRef.current);
      clearTimeout(blurTimerRef.current);
    };
  }, []);

  const requestDirs = (value: string) => {
    clearTimeout(debounceRef.current);
    if (!online) return;
    debounceRef.current = setTimeout(
      () =>
        hosts.length === 1 && hosts[0].type === "local"
          ? onListDirs(value)
          : onListDirs(value, hostId),
      120,
    );
  };

  // The server echoes the prefix, so stale replies for older input are ignored.
  const suggestions =
    (!dirSuggestions.hostId || dirSuggestions.hostId === hostId) &&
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

  // Escape folds the suggestions first, then closes.
  useDialogKeys(nameRef, () =>
    suggestOpen && suggestions.length > 0 ? setSuggestOpen(false) : onClose(),
  );
  const overlay = useOverlayDismiss(onClose);

  const canSubmit = online && dirPath.trim().length > 0 && (!projectOnly || !!name.trim());
  const defaultName = dirPath.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const folder = dirPath.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  const projectFolder = projectFolders.some((v) => {
    if (typeof v !== "string" && v.hostId !== hostId) return false;
    const f = (typeof v === "string" ? v : v.cwd).replaceAll("\\", "/");
    return folder === f || folder.startsWith(f + "/");
  });

  const newProject = defaultName !== "" && defaultName !== "~" && !projectFolder;
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const finalName = (name.trim() || defaultName || "workspace").trim();
    const project = newProject ? projectName.trim() : "";
    onCreate(finalName, dirPath.trim(), hostId || undefined, project || undefined);
    onClose();
  };

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className={projectOnly ? "dialog start-form" : "dialog"}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">
          {projectOnly ? "New project" : projectFolder ? "New Worker task" : "New Workspace"}
        </div>
        <label className="dialog-field">
          <span>Name</span>
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={projectOnly ? "Project name" : defaultName || "Workspace name..."}
          />
        </label>
        <label className="dialog-field path-field">
          <span>Path</span>
          <input
            value={dirPath}
            onChange={(e) => handlePathChange(e.target.value)}
            onKeyDown={handlePathKeyDown}
            onFocus={() => {
              clearTimeout(blurTimerRef.current);
              setSuggestOpen(true);
              requestDirs(dirPath);
            }}
            onBlur={() => {
              // Tapping/clicking anywhere else closes the list — the only way
              // to dismiss on mobile, where there is no Esc. Delayed so a
              // click that lands past the list (e.g. on Create after the
              // list shrinks) completes before the layout shifts. Picking a
              // suggestion never blurs: items preventDefault on mousedown.
              blurTimerRef.current = setTimeout(() => setSuggestOpen(false), 150);
            }}
            placeholder="~/workspace/..."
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
        {online && hostId && (
          <FolderActivity workspaces={workspaces} hostId={hostId} cwd={dirPath.trim()} />
        )}
        {!projectOnly && newProject && (
          <label className="dialog-field">
            <span>Project</span>
            <input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder={defaultName}
            />
          </label>
        )}
        {!online && <p role="status">{hostId ? "Device offline" : "No devices registered"}</p>}
        {(hosts.length > 1 || (hostId && !hosts.some((h) => h.id === hostId))) && (
          <label className="dialog-field">
            <span>Host</span>
            <select
              value={hostId}
              onChange={(e) => {
                clearTimeout(debounceRef.current);
                setHostId(e.target.value);
                setSuggestOpen(false);
                setDirPath("~/");
                setProjectName("");
              }}
            >
              {hostId && !hosts.some((h) => h.id === hostId) && (
                <option value={hostId} disabled>
                  {hostId} · offline
                </option>
              )}
              {hosts.map((h) => (
                <option key={h.id} value={h.id} disabled={!h.connected}>
                  {deviceLabel(h, hosts)}
                  {h.connected ? " · online" : " · offline"}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            Create
          </button>
        </div>
      </form>
    </div>
  );
}
