import { t as uiText, useLocale, type MessageKey } from "../i18n";
import { settingsTabs as tabs, useLeaveGuard } from "../core/navigation";
const tabMessages = {
  General: "general",
  Node: "node",
  Appearance: "appearance",
  Devices: "devices",
  P2P: "p2p",
  Accounts: "accountSettings",
  Providers: "providerSettings",
  Browser: "browserSettings",
  Login: "loginSettings",
} satisfies Record<(typeof tabs)[number], MessageKey>;

import { modelsForDevice } from "../core/conversation";
import { Surface } from "../ui/Surface";
import { memo, startTransition, useEffect, useRef, useState } from "react";
import type { HostInfo, ModelOption } from "../state/useServer";
import { effortOf } from "./EffortSelect";
import { modelsForHost } from "./ModelPicker";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import { PeerStatus, type PeerWorkspace } from "./PeerStatus";
import { Appearance } from "./Appearance";
import { DeviceRegistry } from "../devices/DeviceRegistry";
import { LocalAndroidSettings } from "../surface/LocalAndroidSettings";
import { HarnessSettings } from "./HarnessSettings";
import { harnessSettings, type HarnessRequest } from "yoke-wire/protocol/harness";
import "./settings.css";

type Values = Record<string, string | number | boolean | null>;
type Group = { section: string; name?: string; values: Values };
type Snapshot = { version: string; groups: Group[] };
type Change = Omit<Group, "values"> & { values: Values | null };

const id = (g: { section: string; name?: string }) => JSON.stringify([g.section, g.name]);
const NAMED_SECTIONS = new Set(["accounts", "providers", "shares"]);
const CLEARABLE_FIELDS = new Set([
  "token",
  "ws_endpoint",
  "remote_uploads_url",
  "api_key",
  "proxy",
  "turn_urls",
  "turn_secret",
  "turn_key_api_token",
]);
const HARNESS_PROXY_FIELDS = [
  {
    key: "default",
    get label() {
      return uiText("default2");
    },
  },
  { key: "claude", label: "Claude" },
  { key: "codex", label: "Codex" },
  { key: "cursor", label: "Cursor" },
  { key: "agy", label: "Agy" },
  { key: "qoder", label: "Qoder" },
] as const;
const validShareId = (name: string) =>
  /^[A-Za-z0-9_-]{1,64}$/.test(name) && !Object.hasOwn(Object.prototype, name);

async function request(
  host: string,
  body?: { version: string; changes: Change[] } | HarnessRequest,
  signal?: AbortSignal,
) {
  const res = await fetch(host ? "api/settings?host=" + encodeURIComponent(host) : "api/settings", {
    method: body ? "PATCH" : "GET",
    signal,
    redirect: "error",
    headers: { "X-Agent-Team": "settings", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Snapshot & { error?: string; harnesses?: unknown };
  if (!res.ok || !data.groups) throw new Error(data.error || uiText("couldNotLoadSettings"));
  return { ...data, harnesses: harnessSettings.optional().parse(data.harnesses) };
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
  useLocale();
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
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof request>>>();
  const [changes, setChanges] = useState<Change[]>([]);
  const [selection, setSelection] = useState<string>(appearanceOnly ? "Appearance" : tabs[0]);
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
  const tab = visibleTabs.find((name) => name === requested) ?? visibleTabs[0];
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
  const [proxyUrlModes, setProxyUrlModes] = useState<Record<string, boolean>>({});
  const title = useRef<HTMLDivElement>(null);
  const dirty = changes.length > 0;
  const discard = () => !saving && (!dirty || window.confirm(uiText("discardUnsavedSettings")));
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
        if (active) setError(uiText("couldNotLoadSettingsCheckYourConnection"));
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
          controller.signal.addEventListener("abort", () => reject(Error(uiText("interrupted"))), {
            once: true,
          }),
        ),
      ]);
      setSnapshot(data);
      setChanges([]);
      setProxyUrlModes({});
      setSaved(true);
    } catch (e) {
      if (host) {
        setUncertain(true);
        setError(uiText("saveResultUnknownReloadDeviceSettingsBefore"));
      } else setError(e instanceof Error ? e.message : uiText("saveFailedReloadAndTryAgain"));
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
    const autoCreate = !NAMED_SECTIONS.has(section) && section !== "browser";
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
      replace(!Object.keys(next).length && (original || autoCreate) ? undefined : next);
    }
    function field(
      key: string,
      label: string,
      type = "text",
      placeholder = "",
      bounds?: { min?: number; max?: number },
    ) {
      const masked = type === "password" || original?.values[key] === true;
      const configured = masked && original?.values[key] === true;
      const clearing = configured && pending?.values?.[key] === null;
      const canClear =
        section !== "providers" &&
        (CLEARABLE_FIELDS.has(key) || (section === "harness_proxy" && key !== "no_proxy"));
      const value = values[key];
      return (
        <div className="settings-field">
          <label className="dialog-field">
            <span>{label}</span>
            <input
              type={masked ? "password" : type}
              autoComplete={masked ? "new-password" : "off"}
              min={type === "number" ? bounds?.min : undefined}
              max={type === "number" ? bounds?.max : undefined}
              value={typeof value === "boolean" ? "" : (value ?? "")}
              disabled={clearing}
              placeholder={
                clearing
                  ? uiText("willBeCleared")
                  : configured
                    ? uiText("configuredLeaveBlankToKeep")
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
              type="button"
              className="btn-secondary"
              onClick={() => update({ [key]: clearing ? true : null })}
            >
              {clearing ? uiText("undo") : uiText("clear")}
            </button>
          )}
        </div>
      );
    }
    function check(key: string, label: string, defaultValue = true) {
      const checked = defaultValue ? values[key] !== false : values[key] === true;
      return (
        <label className="dialog-check">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              const next = e.target.checked;
              if (!Object.hasOwn(original?.values ?? {}, key) && next === defaultValue) {
                const rest = { ...pending?.values };
                delete rest[key];
                replace(!Object.keys(rest).length && (original || autoCreate) ? undefined : rest);
              } else update({ [key]: next });
            }}
          />
          {label}
        </label>
      );
    }
    return {
      field,
      check,
      original,
      pending,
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
                  {g.active ? uiText("remove") : uiText("undoRemoval")}
                </button>
              </div>
              {g.active &&
                (provider ? (
                  <>
                    {g.field("base_url", uiText("baseUrl"), "url", "https://…")}
                    {g.field("api_key", "API key", "password")}
                  </>
                ) : (
                  g.field("oauth_token", uiText("oauthToken"), "password")
                ))}
            </Surface>
          );
        })}
        <div className="settings-field">
          <label className="dialog-field">
            <span>{provider ? uiText("newProvider") : uiText("newClaudeAccount")}</span>
            <input
              placeholder={provider ? uiText("providerName") : uiText("accountName")}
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
            {uiText("add")}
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
  const server = editor("server");
  const rtc = editor("rtc");
  const node = editor("node");
  const harnessProxy = editor("harness_proxy");
  const liveBrowser = editor("live_browser");

  function sharesSection() {
    const list = [
      ...new Set([...groups, ...changes].filter((g) => g.section === "shares").map((g) => g.name!)),
    ];
    const name = (names.shares ?? "").trim();
    return (
      <Surface className="settings-group">
        <div className="settings-group-head">
          <strong>{uiText("sharedFolders")}</strong>
        </div>
        <p className="dialog-body settings-note">
          {uiText("exposeLocalFoldersForRemoteBrowsingIds")}
        </p>
        {list.map((n) => {
          const g = editor("shares", n);
          return (
            <div key={n} className="settings-item">
              <div className="settings-row">
                <strong>{n}</strong>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => g.replace(g.active && g.exists ? null : undefined)}
                >
                  {g.active ? uiText("remove") : uiText("undoRemoval")}
                </button>
              </div>
              {g.active && (
                <>
                  {g.field("label", uiText("labelOptional"), "text", uiText("displayName"))}
                  {g.field("path", uiText("absolutePath"), "text", "e.g. /data/docs or D:\\Docs")}
                </>
              )}
            </div>
          );
        })}
        <div className="settings-field">
          <label className="dialog-field">
            <span>{uiText("newShareId")}</span>
            <input
              placeholder={uiText("eGDocs")}
              value={names.shares ?? ""}
              onChange={(e) => setNames({ ...names, shares: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="btn-secondary"
            disabled={!validShareId(name) || list.includes(name)}
            onClick={() => {
              editor("shares", name).replace({});
              setNames({ ...names, shares: "" });
            }}
          >
            {uiText("add")}
          </button>
        </div>
      </Surface>
    );
  }

  function harnessProxyRow(key: (typeof HARNESS_PROXY_FIELDS)[number]["key"], label: string) {
    const origVal = harnessProxy.original?.values[key];
    const rawVal = harnessProxy.values[key];
    const configured = origVal === true;
    const clearing = configured && harnessProxy.pending?.values?.[key] === null;
    const mode = proxyUrlModes[key]
      ? "url"
      : rawVal === false
        ? "direct"
        : typeof rawVal === "string" || rawVal === true
          ? "url"
          : "inherit";
    return (
      <div key={key} className="settings-proxy-row">
        <div className="settings-proxy-head">
          <label htmlFor={`harness-proxy-mode-${key}`}>{label}</label>
          <select
            id={`harness-proxy-mode-${key}`}
            aria-label={uiText("parameterProxyMode", { arg1: label })}
            value={mode}
            onChange={(e) => {
              const next = e.target.value;
              if (next === "inherit") {
                setProxyUrlModes((prev) => {
                  const copy = { ...prev };
                  delete copy[key];
                  return copy;
                });
                harnessProxy.update({ [key]: null });
              } else if (next === "direct") {
                setProxyUrlModes((prev) => {
                  const copy = { ...prev };
                  delete copy[key];
                  return copy;
                });
                harnessProxy.update({ [key]: false });
              } else if (configured) {
                setProxyUrlModes((prev) => {
                  const copy = { ...prev };
                  delete copy[key];
                  return copy;
                });
                harnessProxy.update({ [key]: true });
              } else if (typeof origVal === "string" && rawVal !== origVal) {
                setProxyUrlModes((prev) => ({ ...prev, [key]: true }));
                harnessProxy.update({ [key]: origVal });
              } else {
                setProxyUrlModes((prev) => ({ ...prev, [key]: true }));
              }
            }}
          >
            <option value="inherit">{uiText("inherit")}</option>
            <option value="url">{uiText("proxyUrl")}</option>
            <option value="direct">{uiText("direct")}</option>
          </select>
        </div>
        {mode === "url" && (
          <div className="settings-field">
            <label className="dialog-field">
              <input
                type={configured ? "password" : "url"}
                autoComplete={configured ? "new-password" : "off"}
                aria-label={uiText("parameterProxyUrl", { arg1: label })}
                value={typeof rawVal === "string" ? rawVal : ""}
                disabled={clearing}
                placeholder={
                  clearing
                    ? uiText("willBeCleared")
                    : configured
                      ? uiText("configuredLeaveBlankToKeep")
                      : "http://127.0.0.1:7897"
                }
                onChange={(e) => {
                  const text = e.target.value;
                  if (!text && configured) {
                    harnessProxy.update({ [key]: true });
                    return;
                  }
                  if (!text) {
                    harnessProxy.update({ [key]: origVal ?? null });
                    return;
                  }
                  harnessProxy.update({ [key]: text });
                }}
              />
            </label>
            {configured && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (clearing) {
                    setProxyUrlModes((prev) => {
                      const copy = { ...prev };
                      delete copy[key];
                      return copy;
                    });
                    harnessProxy.update({ [key]: true });
                  } else {
                    setProxyUrlModes((prev) => ({ ...prev, [key]: true }));
                    harnessProxy.update({ [key]: null });
                  }
                }}
              >
                {clearing ? uiText("undo") : uiText("clear")}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="dialog settings-dialog"
      >
        <aside className="settings-nav">
          <div ref={title} tabIndex={-1} id="settings-title" className="dialog-title">
            {uiText("settings")}
          </div>
          {split && !appearanceOnly && !network && !devices && (
            <label className="dialog-field">
              <span>{uiText("configuration")}</span>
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
                  setProxyUrlModes({});
                  setSnapshot(undefined);
                  setTab("General");
                  setHost(e.target.value);
                }}
              >
                {centerSettings && <option value="">{uiText("center")}</option>}
                {host && !hosts?.some((h) => h.id === host) && (
                  <option value={host} disabled>
                    {host}
                    {" " + uiText("offline3")}
                  </option>
                )}
                {hosts?.map((h) => (
                  <option key={h.id} disabled={!h.connected} value={h.id}>
                    {h.label}
                    {!h.connected ? uiText("offline") : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="settings-tabs">
            {visibleTabs.map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
                {uiText(tabMessages[t])}
              </button>
            ))}
          </div>
        </aside>
        <div className="settings-main">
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
            {!local && !snapshot && !error && (
              <p className="dialog-body">{uiText("loadingSettings")}</p>
            )}
            {snapshot && tab === "General" && (
              <>
                {!center && (
                  <>
                    <p className="dialog-body">{uiText("defaultsForNewProjectLeadsAndWorkers")}</p>
                    <div className="dialog-field">
                      <div className="model-field-head">
                        <span>{uiText("model")}</span>
                        {onRefreshModels && connected && (
                          <button
                            type="button"
                            className="model-refresh-btn"
                            aria-label={uiText("refreshModels")}
                            disabled={offline || refreshing}
                            onClick={() => onRefreshModels(targetHostId)}
                          >
                            {refreshing ? uiText("refreshing") : uiText("refreshModels")}
                          </button>
                        )}
                      </div>
                      <select
                        aria-label={uiText("model")}
                        value={model}
                        onChange={(e) =>
                          projects.update({ model: e.target.value || null, effort: null })
                        }
                      >
                        <option value="">{uiText("systemDefault")}</option>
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
                        <span>{uiText("reasoningEffort")}</span>
                        <select
                          value={effort}
                          onChange={(e) => projects.update({ effort: e.target.value || null })}
                        >
                          <option value="">{uiText("modelDefault")}</option>
                          {Array.from(new Set([...levels, effort].filter(Boolean))).map((l) => (
                            <option key={l}>{l}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
                {!host && (
                  <>
                    <Surface className="settings-group">
                      {editor("workspace").field(
                        "archive_after_days",
                        uiText("archiveIdleWorkspacesAfterDays0Disables"),
                        "number",
                        "",
                        { min: 0 },
                      )}
                      {server.field(
                        "remote_uploads_url",
                        uiText("remoteUploadsUrl"),
                        "url",
                        uiText("optional"),
                      )}
                      {server.field("host", uiText("bindHost"), "text", "0.0.0.0")}
                      {server.field("port", uiText("port"), "number", "9800", {
                        min: 1,
                        max: 65535,
                      })}
                      {server.field("web_dir", uiText("webDirectory"), "text", uiText("optional"))}
                      {server.check("debug", uiText("enableDebugEndpoints"), false)}
                      <p className="dialog-body settings-note">
                        {uiText("hostPortAndWebDirectoryChangesApply")}
                      </p>
                    </Surface>
                    <Surface className="settings-group">
                      <div className="settings-group-head">
                        <strong>WebRTC / TURN</strong>
                        {rtc.exists && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => rtc.replace(rtc.active ? null : undefined)}
                          >
                            {rtc.active ? uiText("remove") : uiText("undoRemoval")}
                          </button>
                        )}
                      </div>
                      {(rtc.active || !rtc.exists) && (
                        <>
                          <p className="dialog-body settings-note">
                            {uiText("leaveBlankToFallBackToEnvironment")}
                          </p>
                          {rtc.field(
                            "stun",
                            uiText("stunServer"),
                            "text",
                            "stun:stun.example.com:3478",
                          )}
                          {rtc.field(
                            "turn_urls",
                            uiText("turnUrls"),
                            "text",
                            "turns:turn.example.com:5349",
                          )}
                          {rtc.field(
                            "turn_key_id",
                            uiText("turnKeyId"),
                            "text",
                            uiText("optional"),
                          )}
                          {rtc.field("turn_key_api_token", uiText("turnKeyApiToken"), "password")}
                          {rtc.field("turn_secret", uiText("turnSecret"), "password")}
                        </>
                      )}
                    </Surface>
                  </>
                )}
              </>
            )}
            {snapshot && tab === "Node" && (
              <>
                {snapshot.harnesses && (
                  <HarnessSettings
                    key={host}
                    settings={snapshot.harnesses}
                    version={snapshot.version}
                    disabled={dirty || offline || saving || uncertain}
                    refresh={async () =>
                      setSnapshot(await request(host, undefined, AbortSignal.timeout(20000)))
                    }
                    apply={async (body) => {
                      setSaving(true);
                      try {
                        setSnapshot(await request(host, body, AbortSignal.timeout(20000)));
                      } finally {
                        setSaving(false);
                      }
                    }}
                  />
                )}
                <Surface className="settings-group">
                  <div className="settings-group-head">
                    <strong>{uiText("nodeRuntime")}</strong>
                  </div>
                  {node.check("portable", uiText("portableWorkspacesTakesEffectOnRestart"), false)}
                  {node.field(
                    "idle_reap_sec",
                    uiText("idleProcessReclaimSeconds0Disables"),
                    "number",
                    "0",
                    { min: 0, max: 2147483 },
                  )}
                  {node.field("proxy", uiText("httpSProxy"), "text", "http://127.0.0.1:7897")}
                  {node.field(
                    "codex_home",
                    uiText("codexHomeDirectory"),
                    "text",
                    "~/.codex (env CODEX_HOME fallback)",
                  )}
                  {node.field(
                    "pdfimages",
                    uiText("pdfimagesExecutablePath"),
                    "text",
                    "Auto / env AGENT_TEAM_PDFIMAGES fallback",
                  )}
                  {node.field(
                    "plugin_env_allowlist",
                    uiText("pluginEnvAllowlistCommaSeparated"),
                    "text",
                    "e.g. MY_API_KEY, OTHER_VAR",
                  )}
                  {node.check("debug", uiText("enableDebugEndpoints"), false)}
                </Surface>
                <Surface className="settings-group">
                  <div className="settings-group-head">
                    <strong>{uiText("harnessProxy")}</strong>
                    {harnessProxy.exists && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          if (harnessProxy.active) setProxyUrlModes({});
                          harnessProxy.replace(harnessProxy.active ? null : undefined);
                        }}
                      >
                        {harnessProxy.active ? uiText("remove") : uiText("undoRemoval")}
                      </button>
                    )}
                  </div>
                  {(harnessProxy.active || !harnessProxy.exists) && (
                    <>
                      <p className="dialog-body settings-note">
                        {uiText("perHarnessProxyOverridesLeaveOnInherit")}
                      </p>
                      {HARNESS_PROXY_FIELDS.map(({ key, label }) => harnessProxyRow(key, label))}
                      {harnessProxy.field(
                        "no_proxy",
                        uiText("bypassHostsCommaSeparated"),
                        "text",
                        "localhost, internal.example.com",
                      )}
                    </>
                  )}
                </Surface>
                <Surface className="settings-group">
                  <div className="settings-group-head">
                    <strong>{uiText("liveBrowser")}</strong>
                  </div>
                  {liveBrowser.check("enabled", uiText("enableLiveBrowserStreaming"))}
                  {liveBrowser.field(
                    "idle_seconds",
                    uiText("closeIdleBrowserAfterSeconds"),
                    "number",
                    "300",
                    { min: 15, max: 86400 },
                  )}
                  <p>{uiText("devicesCanDiscoverChromeOrEdgeAutomatically")}</p>
                </Surface>
                {sharesSection()}
              </>
            )}
            {snapshot && tab === "Accounts" && (
              <>
                <p className="dialog-body">{uiText("localLoginStaysAvailableAddOtherClaude")}</p>
                {credentials("accounts")}
              </>
            )}
            {snapshot && tab === "Providers" && (
              <>
                {editor("cursor").field("api_key", uiText("cursorApiKey"), "password")}
                <p className="dialog-body">{uiText("enterTheApiKeyAgainWhenChanging")}</p>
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
                  {uiText("manageBrowserConnection")}
                </label>
                {browser.active && (
                  <>
                    <p className="dialog-body">{uiText("useOneConnectionFieldOrLeaveAll")}</p>
                    {browser.field("user_data_dir", uiText("userDataDirectory"))}
                    {browser.field("socket", uiText("forwardedSocket"))}
                    {browser.field(
                      "ws_endpoint",
                      uiText("websocketEndpoint"),
                      "password",
                      "ws:// or wss://",
                    )}
                    {browser.field("token", uiText("endpointToken"), "password")}
                    {browser.field("idle_timeout", uiText("idleTimeout"), "text", "30m")}
                    {browser.check("background_new_pages", uiText("openNewPagesInBackground"))}
                    {browser.check("redact_network_headers", uiText("redactNetworkHeaders"))}
                  </>
                )}
              </>
            )}
            {snapshot && tab === "Login" && (
              <>
                <p className="dialog-body">
                  {auth.exists
                    ? uiText("loginEnabledManageTheSessionSecretOr")
                    : uiText("loginIsDisabledSetAUsernameAnd")}
                </p>
                {auth.field("username", uiText("username"))}
                {auth.field("password", uiText("password"), "password")}
                {auth.field("max_age_days", uiText("sessionLifetimeDays"), "number", "30")}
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
                  {uiText("signOut")}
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
                    setProxyUrlModes({});
                    setUncertain(false);
                    setError("");
                    setSaved(false);
                    setRevision(revision + 1);
                  }
                }}
              >
                {uiText("reload")}
              </button>
            )}
            {!local && saved && <span role="status">{uiText("saved")}</span>}
            <button className="btn-secondary" disabled={saving} onClick={close}>
              {dirty && !local ? uiText("cancel") : uiText("close")}
            </button>
            {!local && (
              <button
                className="btn-primary"
                disabled={!dirty || saving || offline || uncertain}
                onClick={() => void save()}
              >
                {saving ? uiText("saving") : uiText("saveChanges")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
