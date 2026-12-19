import { taskModels } from "../core/conversation";
import { deviceLabel } from "../core/device-label";
import { BACKEND_GROUPS } from "./ModelPicker";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import type { HostInfo, ModelOption } from "../state/useServer";

type TaskHost = Pick<HostInfo, "id" | "label" | "connected" | "models"> & { taskChat?: boolean };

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
  onClose: () => void;
}) {
  const modelSelectId = useId();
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
      setChoice(drafts.current.get(id) ?? (id && !worker ? recall(id) : empty));
    },
    [worker],
  );

  const pickable = hosts.filter((h) => h.connected && h.taskChat);
  useEffect(() => {
    const ready = hosts.filter((h) => h.connected && h.taskChat);
    if (!hostId) {
      if (preferredHostId) chooseDevice(preferredHostId);
      else if (ready.length === 1) chooseDevice(ready[0].id);
    }
  }, [hostId, hosts, chooseDevice, preferredHostId]);

  const chosen = hosts.find((h) => h.id === hostId);
  const deviceModels = chosen?.models?.length ? chosen.models : models;
  const compatible = taskModels(deviceModels, !!chosen?.taskChat);
  const chosenReady = !!chosen && chosen.connected && !!chosen.taskChat;
  const refreshing = !!(hostId && refreshingModels?.[hostId]);
  const selected = compatible.find((m) => m.id === choice.model && m.backend === choice.backend);
  const levels = selected?.effortLevels ?? [];
  const effort = levels.includes(choice.effort) ? choice.effort : "";
  const canSubmit = !!onCreate && connected && chosenReady && !!selected;

  const fallbackName = worker ? "Worker" : "Temporary conversation";
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const title = name.trim() || fallbackName;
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
        aria-label="New conversation"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="dialog-title">{worker ? "New worker" : "New conversation"}</div>
        <p className="dialog-body">
          {worker
            ? "This worker can read the shared board and notes. Reporting to the leader starts off."
            : "No folder required. File search needs your permission. Terminal access is off."}
        </p>
        <label className="dialog-field">
          <span>Title</span>
          <input
            ref={nameRef}
            readOnly={!onCreate}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={fallbackName}
          />
        </label>
        <label className="dialog-field">
          <span>Device</span>
          <select
            value={hostId}
            disabled={!connected || !onCreate}
            onChange={(e) => chooseDevice(e.target.value)}
          >
            <option value="" disabled>
              Select a device
            </option>
            {hostId && !chosenReady && (
              <option value={hostId} disabled>
                {chosen ? deviceLabel(chosen, hosts) : hostId} · unavailable
              </option>
            )}
            {pickable.map((h) => (
              <option key={h.id} value={h.id}>
                {deviceLabel(h, hosts)}
              </option>
            ))}
          </select>
        </label>
        <div className="dialog-field">
          <div className="model-field-head">
            <label htmlFor={modelSelectId}>
              Model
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
                aria-label="Refresh models"
                disabled={!connected || !onCreate || !chosenReady || refreshing}
                onClick={() => hostId && onRefreshModels(hostId)}
              >
                {refreshing ? "Refreshing…" : "Refresh models"}
              </button>
            )}
          </div>
          <select
            id={modelSelectId}
            aria-label="Model"
            value={selected?.id ?? ""}
            disabled={!connected || !onCreate || !chosenReady}
            onChange={(e) => {
              const m = compatible.find((m) => m.id === e.target.value);
              editChoice(m ? { backend: m.backend, model: m.id, effort: "" } : empty);
            }}
          >
            <option value="" disabled>
              Select a model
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
            <span>Reasoning effort</span>
            <select
              value={effort}
              disabled={!connected || !onCreate || !chosenReady}
              onChange={(e) => editChoice({ ...choice, effort: e.target.value })}
            >
              <option value="">Model default</option>
              {levels.map((level) => (
                <option key={level}>{level}</option>
              ))}
            </select>
          </label>
        )}
        {!connected ? (
          <p role="status">Disconnected</p>
        ) : !onCreate ? (
          <p role="status">Temporary conversations are unavailable on this server.</p>
        ) : !pickable.length ? (
          <p role="status">No online device supports temporary conversations.</p>
        ) : (
          !compatible.length && <p role="status">No compatible model available.</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            Start
          </button>
        </div>
      </form>
    </div>
  );
}
