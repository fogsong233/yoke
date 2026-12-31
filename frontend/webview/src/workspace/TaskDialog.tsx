import { t as uiText, useLocale } from "../i18n";
import { modelsForDevice } from "../core/conversation";
import { deviceLabel } from "../core/device-label";
import { BACKEND_GROUPS } from "./ModelPicker";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import type { HostInfo, ModelOption } from "../state/useServer";

type TaskHost = Pick<HostInfo, "id" | "label" | "connected" | "models" | "taskChat" | "codexOnly">;

type Choice = { backend: string; model: string; effort: string };
const empty: Choice = { backend: "", model: "", effort: "" };

function preferenceKey(hostId: string) {
  return "agent-team.task-choice." + hostId;
}

function recall(hostId: string): Choice {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preferenceKey(hostId)) ?? "null");
    if (
      value &&
      typeof value === "object" &&
      "backend" in value &&
      typeof value.backend === "string" &&
      "model" in value &&
      typeof value.model === "string" &&
      "effort" in value &&
      typeof value.effort === "string"
    ) {
      return { backend: value.backend, model: value.model, effort: value.effort };
    }
  } catch {}
  return empty;
}

export function TaskDialog({
  hosts,
  worker = false,
  models,
  connected,
  preferredHostId,
  onRefreshModels,
  refreshingModels,
  onCreate,
  folder,
  onClose,
}: {
  hosts: TaskHost[];
  worker?: boolean;
  models: ModelOption[];
  connected: boolean;
  preferredHostId?: string;
  onRefreshModels?: (hostId: string) => void;
  refreshingModels?: Record<string, boolean>;
  onCreate?: (name: string, hostId: string, model: string, effort?: string) => void | boolean;
  folder?: {
    list: (prefix: string, hostId: string) => void;
    suggestions: { hostId?: string; prefix: string; dirs: string[] };
    create: (name: string, hostId: string, path: string) => boolean;
  };
  onClose: () => void;
}) {
  useLocale();
  const modelSelectId = useId();
  const dirsId = useId();
  const [directory, setDirectory] = useState("");
  const path = directory.trim();
  const allowFolder = !!folder && !worker;
  const nameRef = useRef<HTMLInputElement>(null);
  useDialogKeys(nameRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  const [name, setName] = useState("");
  const [hostId, setHostId] = useState("");
  const drafts = useRef(new Map<string, Choice>());
  const [choice, setChoice] = useState(empty);
  function editChoice(next: Choice) {
    drafts.current.set(hostId, next);
    setChoice(next);
  }
  const chooseDevice = useCallback(
    (id: string) => {
      setHostId(id);
      setDirectory("");
      setChoice(drafts.current.get(id) ?? (id && !worker ? recall(id) : empty));
    },
    [worker],
  );

  const pickable = hosts.filter((h) => h.connected && (h.taskChat || allowFolder));
  const list = folder?.list;
  useEffect(() => {
    if (!allowFolder || !list || !path || !hostId || !connected) return;
    const timeout = setTimeout(() => list(path, hostId), 150);
    return () => clearTimeout(timeout);
  }, [allowFolder, list, path, hostId, connected]);
  useEffect(() => {
    const ready = hosts.filter((h) => h.connected && (h.taskChat || allowFolder));
    if (!hostId) {
      if (preferredHostId) chooseDevice(preferredHostId);
      else if (ready.length === 1) chooseDevice(ready[0].id);
    }
  }, [hostId, hosts, chooseDevice, preferredHostId, allowFolder]);

  const chosen = hosts.find((h) => h.id === hostId);
  const compatible = modelsForDevice(models, chosen, true);
  const chosenReady = !!chosen?.connected && (allowFolder || !!chosen.taskChat);
  const refreshing = !!(hostId && refreshingModels?.[hostId]);
  const selected = compatible.find((m) => m.id === choice.model && m.backend === choice.backend);
  const levels = selected?.effortLevels ?? [];
  const effort = levels.includes(choice.effort) ? choice.effort : "";
  const folderRequired = allowFolder && !!chosen && (!chosen.taskChat || !onCreate);
  const withFolder = allowFolder && !!path;
  const canSubmit =
    connected && chosenReady && (withFolder || (!!onCreate && !!chosen?.taskChat && !!selected));

  const fallbackName = worker ? uiText("worker2") : uiText("temporaryConversation");
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const title = name.trim() || fallbackName;
    if (withFolder && folder) {
      if (folder.create(title, hostId, path)) onClose();
      return;
    }
    if (!onCreate || !selected) return;
    const sent = effort
      ? onCreate(title, hostId, selected.id, effort)
      : onCreate(title, hostId, selected.id);
    if (sent === false) return;
    if (!worker) {
      try {
        localStorage.setItem(
          preferenceKey(hostId),
          JSON.stringify({ backend: selected.backend, model: selected.id, effort }),
        );
      } catch {}
    }
    onClose();
  };

  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className={worker ? "dialog" : "dialog start-form"}
        role="dialog"
        aria-modal="true"
        aria-label={worker ? uiText("newWorker") : uiText("newChat")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">{worker ? uiText("newWorker") : uiText("newChat")}</div>
        <p className="dialog-body">
          {worker && uiText("thisWorkerCanReadTheSharedBoard") + " "}
          {uiText("agentsMayRunCommandsAndAccessFiles")}
        </p>
        <label className="dialog-field">
          <span>{uiText("title")}</span>
          <input
            ref={nameRef}
            readOnly={!onCreate && !allowFolder}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={fallbackName}
          />
        </label>
        <label className="dialog-field">
          <span>{uiText("device")}</span>
          <select
            value={hostId}
            disabled={!connected || (!onCreate && !allowFolder)}
            onChange={(e) => chooseDevice(e.target.value)}
          >
            <option value="" disabled>
              {uiText("selectADevice")}
            </option>
            {hostId && !chosenReady && (
              <option value={hostId} disabled>
                {chosen ? deviceLabel(chosen, hosts) : hostId}
                {" " + uiText("unavailable2")}
              </option>
            )}
            {pickable.map((h) => (
              <option key={h.id} value={h.id}>
                {deviceLabel(h, hosts)}
              </option>
            ))}
          </select>
        </label>
        {allowFolder && folder && (
          <label className="dialog-field">
            <span>{folderRequired ? uiText("folder") : uiText("workspaceFolderOptional")}</span>
            <input
              required={folderRequired}
              value={directory}
              disabled={!connected || !chosenReady}
              list={dirsId}
              onChange={(e) => setDirectory(e.target.value)}
            />
            <datalist id={dirsId}>
              {folder.suggestions?.prefix === path &&
                folder.suggestions.hostId === hostId &&
                folder.suggestions.dirs.map((dir) => <option key={dir} value={dir} />)}
            </datalist>
          </label>
        )}
        {!withFolder && !folderRequired && chosen?.taskChat !== false && (
          <>
            <div className="dialog-field">
              <div className="model-field-head">
                <label htmlFor={modelSelectId}>
                  {uiText("model")}
                  {selected && (
                    <span aria-hidden="true">
                      {" "}
                      · {BACKEND_GROUPS.find((g) => g.backend === selected.backend)?.label}
                    </span>
                  )}
                </label>
                {onRefreshModels && (
                  <button
                    type="button"
                    className="model-refresh-btn"
                    aria-label={uiText("refreshModels")}
                    disabled={!connected || !onCreate || !chosenReady || refreshing}
                    onClick={() => hostId && onRefreshModels(hostId)}
                  >
                    {refreshing ? uiText("refreshing") : uiText("refreshModels")}
                  </button>
                )}
              </div>
              <select
                id={modelSelectId}
                aria-label={uiText("model")}
                value={selected?.id ?? ""}
                disabled={!connected || !onCreate || !chosenReady}
                onChange={(e) => {
                  const m = compatible.find((m) => m.id === e.target.value);
                  editChoice(m ? { backend: m.backend, model: m.id, effort: "" } : empty);
                }}
              >
                <option value="" disabled>
                  {uiText("selectAModel")}
                </option>
                {BACKEND_GROUPS.map(({ backend, label }) => {
                  const options = compatible.filter((m) => m.backend === backend);
                  return options.length ? (
                    <optgroup label={label} key={backend}>
                      {options.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null;
                })}
              </select>
            </div>
            {levels.length > 0 && (
              <label className="dialog-field">
                <span>{uiText("reasoningEffort")}</span>
                <select
                  value={effort}
                  disabled={!connected || !onCreate || !chosenReady}
                  onChange={(e) => editChoice({ ...choice, effort: e.target.value })}
                >
                  <option value="">{uiText("modelDefault")}</option>
                  {levels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {!connected ? (
          <p role="status">{uiText("disconnected")}</p>
        ) : withFolder || folderRequired ? null : !onCreate || chosen?.taskChat === false ? (
          <p role="status">{uiText("temporaryConversationsAreUnavailableOnThisServer")}</p>
        ) : !pickable.length ? (
          <p role="status">{uiText("noOnlineDeviceSupportsTemporaryConversations")}</p>
        ) : (
          !compatible.length && <p role="status">{uiText("noCompatibleModelAvailable")}</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            {uiText("start")}
          </button>
        </div>
      </form>
    </div>
  );
}
