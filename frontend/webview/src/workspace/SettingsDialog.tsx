import { settingsTabs as tabs, useLeaveGuard } from "../core/navigation";
import { modelsForDevice } from "../core/conversation";
import { Surface } from "../ui/Surface";
import { memo, startTransition, useEffect, useRef, useState } from "react";
import type { HostInfo, ModelOption } from "../state/useServer";
import { effortOf } from "./EffortSelect";
import { modelsForHost } from "./ModelPicker";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import { PeerStatus, type PeerWorkspace } from "./PeerStatus";
import { Appearance } from "./Appearance";
import { DeviceRegistry } from "../panels/DeviceRegistry";
import { LocalAndroidSettings } from "../surface/LocalAndroidSettings";
import "./settings.css";

type Values = Record<string, string | number | boolean | null>;
type Group = { section: string; name?: string; values: Values };
type Snapshot = { version: string; groups: Group[] };
type Change = Omit<Group, "values"> & { values: Values | null };

const id = (g: { section: string; name?: string }) => JSON.stringify([g.section, g.name]);

async function request(
  host: string,
  body?: { version: string; changes: Change[] },
  signal?: AbortSignal,
) {
  const res = await fetch(host ? "api/settings?host=" + encodeURIComponent(host) : "api/settings", {
    method: body ? "PATCH" : "GET",
    signal,
    redirect: "error",
    headers: { "X-Agent-Team": "settings", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Snapshot & { error?: string };
  if (!res.ok || !data.groups) throw new Error(data.error || "Could not load settings.");
  return data;
}

export const SettingsDialog = memo(function SettingsDialog({
  hosts,
  peerWorkspaces,
  activeId,
  connected,
  centerSettings = true,
  selectedTab,
  onTab,
  models: catalog,
  onRefreshModels,
  refreshingModels,
  onClose,
}: {
  hosts?: HostInfo[];
  peerWorkspaces?: PeerWorkspace[];
  activeId?: string;
  connected?: boolean;
  centerSettings?: boolean;
  selectedTab?: string;
  onTab?: (tab: string) => void;
  models: ModelOption[];
  onRefreshModels?: (hostId?: string) => void;
  refreshingModels?: Record<string, boolean>;
  onClose: () => void;
}) {
  const firstOnline = hosts?.find((h) => h.connected)?.id;
  const [host, setHost] = useState(() => (centerSettings ? "" : (firstOnline ?? "")));
  const device = hosts?.find((h) => h.id === host);
  const appearanceOnly = !centerSettings && (!host || !firstOnline);
  const split =
    !centerSettings ||
    !!host ||
    (hosts !== undefined && (!hosts.length || hosts.some((h) => h.type === "remote")));
  const offline = !!host && !hosts?.some((h) => h.id === host && h.connected);
  const pendingSave = useRef<AbortController | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const center = split && !host;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [changes, setChanges] = useState<Change[]>([]);
  const [selection, setSelection] = useState(appearanceOnly ? "Appearance" : tabs[0]);
  const visibleTabs = tabs.filter((t) => {
    if (t === "Devices") return !centerSettings;
    if (t === "P2P") return true;
    if (appearanceOnly) return t === "Appearance";
    if (device?.codexOnly) return t === "General" || t === "Appearance";
    return (
      !split || t === "General" || t === "Appearance" || (center ? t === "Login" : t !== "Login")
    );
  });
  const requested = selectedTab ?? selection;
  const tab = visibleTabs.includes(requested) ? requested : visibleTabs[0];
  const setTab = (name: string) => {
    setSelection(name);
    onTab?.(name);
  };

  useEffect(() => {
    if (selectedTab && selectedTab !== tab) onTab?.(tab);
  }, [selectedTab, tab, onTab]);
  const network = tab === "P2P";
  const devices = tab === "Devices";
  const local = tab === "Appearance" || network || devices;
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  const [names, setNames] = useState<Record<string, string>>({});
  const title = useRef<HTMLDivElement>(null);
  const dirty = changes.length > 0;
  const discard = () => !saving && (!dirty || window.confirm("Discard unsaved settings?"));
  useLeaveGuard((next) => !!next.settings || discard());
  const close = () => {
    if (discard()) onClose();
  };
  useDialogKeys(title, close);
  const overlay = useOverlayDismiss(close);
  useEffect(() => {
    if (!centerSettings && !host && firstOnline) setHost(firstOnline);
  }, [centerSettings, host, firstOnline]);
  useEffect(() => {
    if (network || devices || appearanceOnly || snapshot || (!centerSettings && offline)) return;
    const controller = new AbortController();
    const timer = host ? setTimeout(() => controller.abort(), 20000) : undefined;
    let active = true;
    void request(host, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) startTransition(() => setSnapshot(data));
      })
      .catch(() => {
        if (active) setError("Could not load settings. Check your connection and sign-in.");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [revision, host, appearanceOnly, snapshot, centerSettings, offline, network, devices]);

  useEffect(() => {
    if (offline) pendingSave.current?.abort();
  }, [offline]);
  useEffect(
    () => () => {
      pendingSave.current?.abort();
    },
    [],
  );

  async function save() {
    if (appearanceOnly || !snapshot || saving || !dirty || offline || uncertain) return;
    const controller = new AbortController();
    pendingSave.current = controller;
    const timer = host ? setTimeout(() => controller.abort(), 20000) : undefined;
    setSaving(true);
    setError("");
    try {
      const data = await Promise.race([
        request(host, { version: snapshot.version, changes }, controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () => reject(Error("Interrupted")), {
            once: true,
          }),
        ),
      ]);
      setSnapshot(data);
      setChanges([]);
      setSaved(true);
    } catch (e) {
      if (host) {
        setUncertain(true);
        setError("Save result unknown. Reload device settings before retrying.");
      } else setError(e instanceof Error ? e.message : "Save failed. Reload and try again.");
    } finally {
      clearTimeout(timer);
      pendingSave.current = null;
      setSaving(false);
    }
  }
  const groups = snapshot?.groups ?? [];
  function editor(section: string, name?: string) {
    const group = { section, name };
    const original = groups.find((g) => id(g) === id(group));
    const pending = changes.find((g) => id(g) === id(group));
    const values = { ...original?.values, ...pending?.values };
    function replace(next: Values | null | undefined) {
      setSaved(false);
      if (!uncertain) setError("");
      setChanges((prev) => {
        const rest = prev.filter((g) => id(g) !== id(group));
        return next === undefined ? rest : [...rest, { ...group, values: next }];
      });
    }
    function update(fields: Values) {
      const next = { ...pending?.values, ...fields };
      for (const [key, v] of Object.entries(next)) {
        if (v === (original?.values[key] ?? null)) delete next[key];
      }
      replace(original && !Object.keys(next).length ? undefined : next);
    }
    function field(key: string, label: string, type = "text", placeholder = "") {
      const masked = type === "password" || original?.values[key] === true;
      const configured = masked && original?.values[key] === true;
      const clearing = configured && pending?.values?.[key] === null;
      const canClear =
        ["token", "ws_endpoint", "remote_uploads_url", "api_key"].includes(key) &&
        section !== "providers";
      const value = values[key];
      return (
        <div className="settings-field">
          <label className="dialog-field">
            <span>{label}</span>
            <input
              type={masked ? "password" : type}
              autoComplete={masked ? "new-password" : "off"}
              value={typeof value === "boolean" ? "" : (value ?? "")}
              disabled={clearing}
              placeholder={
                clearing
                  ? "Will be cleared"
                  : configured
                    ? "Configured · leave blank to keep"
                    : placeholder
              }
              onChange={(e) => {
                const text = e.target.value;
                if (!text && masked) {
                  update({ [key]: original?.values[key] ?? null });
                  return;
                }
                update({ [key]: type === "number" ? (text ? Number(text) : null) : text || null });
              }}
            />
          </label>
          {configured && canClear && (
            <button
              className="btn-secondary"
              onClick={() => update({ [key]: clearing ? true : null })}
            >
              {clearing ? "Undo" : "Clear"}
            </button>
          )}
        </div>
      );
    }
    function check(key: string, label: string) {
      return (
        <label className="dialog-check">
          <input
            type="checkbox"
            checked={values[key] !== false}
            onChange={(e) => update({ [key]: e.target.checked })}
          />
          {label}
        </label>
      );
    }
    return {
      field,
      check,
      values,
      update,
      replace,
      exists: !!original,
      active: pending ? pending.values !== null : !!original,
    };
  }
  function credentials(section: "accounts" | "providers") {
    const provider = section === "providers";
    const list = [
      ...new Set([...groups, ...changes].filter((g) => g.section === section).map((g) => g.name!)),
    ];
    const name = (names[section] ?? "").trim();
    return (
      <>
        {list.map((n) => {
          const g = editor(section, n);
          return (
            <Surface key={n} className="settings-group">
              <div className="settings-row">
                <strong>{n}</strong>
                <button
                  className="btn-secondary"
                  onClick={() => g.replace(g.active && g.exists ? null : undefined)}
                >
                  {g.active ? "Remove" : "Undo removal"}
                </button>
              </div>
              {g.active &&
                (provider ? (
                  <>
                    {g.field("base_url", "Base URL", "url", "https://…")}
                    {g.field("api_key", "API key", "password")}
                  </>
                ) : (
                  g.field("oauth_token", "OAuth token", "password")
                ))}
            </Surface>
          );
        })}
        <div className="settings-field">
          <label className="dialog-field">
            <span>{provider ? "New provider" : "New Claude account"}</span>
            <input
              placeholder={provider ? "Provider name" : "Account name"}
              value={names[section] ?? ""}
              onChange={(e) => setNames({ ...names, [section]: e.target.value })}
            />
          </label>
          <button
            className="btn-secondary"
            disabled={!/^[\w-]+$/.test(name) || list.includes(name)}
            onClick={() => {
              editor(section, name).replace({});
              setNames({ ...names, [section]: "" });
            }}
          >
            Add
          </button>
        </div>
      </>
    );
  }
  const projects = editor("projects");
  const model = String(projects.values.model ?? "");
  const effort = String(projects.values.effort ?? "");
  const deviceModels = modelsForDevice(
    modelsForHost(hosts ?? [], host || undefined, catalog),
    device,
  );
  const { levels } = effortOf(deviceModels, model);
  const targetHostId = host || (hosts?.length === 1 ? hosts[0].id : undefined);
  const refreshing = !!(targetHostId && refreshingModels?.[targetHostId]);
  const browser = editor("browser");
  const auth = editor("auth");
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="dialog settings-dialog"
      >
        <div ref={title} tabIndex={-1} id="settings-title" className="dialog-title">
          Settings
        </div>
        {split && !appearanceOnly && !network && !devices && (
          <label className="dialog-field">
            <span>Configuration</span>
            <select
              value={host}
              disabled={saving}
              onChange={(e) => {
                if (!discard()) return;
                setChanges([]);
                setUncertain(false);
                setSaved(false);
                setError("");
                setNames({});
                setSnapshot(undefined);
                setTab("General");
                setHost(e.target.value);
              }}
            >
              {centerSettings && <option value="">Center</option>}
              {host && !hosts?.some((h) => h.id === host) && (
                <option value={host} disabled>
                  {host} · offline
                </option>
              )}
              {hosts?.map((h) => (
                <option key={h.id} disabled={!h.connected} value={h.id}>
                  {h.label}
                  {!h.connected ? " · offline" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="settings-tabs">
          {visibleTabs.map((t) => (
            <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <fieldset key={tab} disabled={!local && saving} className="settings-content">
          {(tab === "General" || (appearanceOnly && tab === "Appearance")) && (
            <LocalAndroidSettings />
          )}
          {tab === "Appearance" && <Appearance />}
          {devices && <DeviceRegistry hosts={hosts} />}
          {network && (
            <PeerStatus
              workspaces={peerWorkspaces ?? []}
              activeId={activeId}
              hosts={hosts ?? []}
              connected={!!connected}
            />
          )}
          {!local && !snapshot && !error && <p className="dialog-body">Loading settings…</p>}
          {snapshot && tab === "General" && (
            <>
              {!center && (
                <>
                  <p className="dialog-body">Defaults for new project leads and workers.</p>
                  <div className="dialog-field">
                    <div className="model-field-head">
                      <span>Model</span>
                      {onRefreshModels && connected && (
                        <button
                          type="button"
                          className="model-refresh-btn"
                          aria-label="Refresh models"
                          disabled={offline || refreshing}
                          onClick={() => onRefreshModels(targetHostId)}
                        >
                          {refreshing ? "Refreshing…" : "Refresh models"}
                        </button>
                      )}
                    </div>
                    <select
                      aria-label="Model"
                      value={model}
                      onChange={(e) =>
                        projects.update({ model: e.target.value || null, effort: null })
                      }
                    >
                      <option value="">System default</option>
                      {model && !deviceModels.some((m) => m.id === model) && (
                        <option>{model}</option>
                      )}
                      {deviceModels.map((m) => (
                        <option value={m.id} key={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {(levels.length > 0 || effort) && (
                    <label className="dialog-field">
                      <span>Reasoning effort</span>
                      <select
                        value={effort}
                        onChange={(e) => projects.update({ effort: e.target.value || null })}
                      >
                        <option value="">Model default</option>
                        {Array.from(new Set([...levels, effort].filter(Boolean))).map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </>
              )}
              {!host && (
                <Surface className="settings-group">
                  {editor("workspace").field(
                    "archive_after_days",
                    "Archive idle workspaces after (days, 0 disables)",
                    "number",
                  )}
                  {editor("server").field(
                    "remote_uploads_url",
                    "Remote uploads URL",
                    "url",
                    "Optional",
                  )}
                </Surface>
              )}
            </>
          )}
          {snapshot && tab === "Accounts" && (
            <>
              <p className="dialog-body">
                Local login stays available. Add other Claude accounts here.
              </p>
              {credentials("accounts")}
            </>
          )}
          {snapshot && tab === "Providers" && (
            <>
              {editor("cursor").field("api_key", "Cursor API key", "password")}
              <p className="dialog-body">Enter the API key again when changing a provider URL.</p>
              {credentials("providers")}
            </>
          )}
          {snapshot && tab === "Browser" && (
            <>
              <label className="dialog-check">
                <input
                  type="checkbox"
                  checked={browser.active}
                  onChange={(e) =>
                    browser.replace(
                      e.target.checked
                        ? browser.exists
                          ? undefined
                          : {}
                        : browser.exists
                          ? null
                          : undefined,
                    )
                  }
                />
                Manage browser connection
              </label>
              {browser.active && (
                <>
                  <p className="dialog-body">
                    Use one connection field or leave all three blank for local Chrome.
                  </p>
                  {browser.field("user_data_dir", "User data directory")}
                  {browser.field("socket", "Forwarded socket")}
                  {browser.field(
                    "ws_endpoint",
                    "WebSocket endpoint",
                    "password",
                    "ws:// or wss://",
                  )}
                  {browser.field("token", "Endpoint token", "password")}
                  {browser.field("idle_timeout", "Idle timeout", "text", "30m")}
                  {browser.check("background_new_pages", "Open new pages in background")}
                  {browser.check("redact_network_headers", "Redact network headers")}
                </>
              )}
            </>
          )}
          {snapshot && tab === "Login" && (
            <>
              <p className="dialog-body">
                {auth.exists
                  ? "Login enabled. Manage the session secret or disable login in config.toml."
                  : "Login is disabled. Set a username and password to enable it. A session secret will be generated."}
              </p>
              {auth.field("username", "Username")}
              {auth.field("password", "Password", "password")}
              {auth.field("max_age_days", "Session lifetime (days)", "number", "30")}
            </>
          )}
        </fieldset>
        {!local && error && <div role="alert">{error}</div>}
        <div className="dialog-actions">
          {!centerSettings && (
            <form
              action="/logout"
              method="post"
              onSubmit={(event) => {
                if (saving || !discard()) event.preventDefault();
              }}
            >
              <button type="submit" className="btn-secondary" disabled={saving}>
                Sign out
              </button>
            </form>
          )}
          {!local && error && (
            <button
              className="btn-secondary"
              onClick={() => {
                if (discard()) {
                  setSnapshot(undefined);
                  setChanges([]);
                  setUncertain(false);
                  setError("");
                  setSaved(false);
                  setRevision(revision + 1);
                }
              }}
            >
              Reload
            </button>
          )}
          {!local && saved && <span role="status">Saved</span>}
          <button className="btn-secondary" disabled={saving} onClick={close}>
            {dirty && !local ? "Cancel" : "Close"}
          </button>
          {!local && (
            <button
              className="btn-primary"
              disabled={!dirty || saving || offline || uncertain}
              onClick={() => void save()}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
