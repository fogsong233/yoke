import { useEffect, useState } from "react";
import {
  builtinHarnessIds,
  harnessId,
  harnessModes,
  harnessRequest,
  type HarnessRequest,
  type HarnessSettings as Settings,
  type HarnessStatus,
} from "yoke-wire/protocol/harness";
import { t, type MessageKey } from "../i18n";
import { Surface } from "../ui/Surface";

const reasonKeys = {
  disabled: "harnessDisabled",
  missing_executable: "harnessMissingExecutable",
  missing_sdk: "harnessMissingSdk",
  missing_managed: "harnessMissingManaged",
  unsupported_managed: "harnessUnsupportedManaged",
  invalid_installation: "harnessInvalidInstallation",
  probe_failed: "harnessProbeFailed",
} satisfies Record<NonNullable<HarnessStatus["code"]>, MessageKey>;

const modes = {
  auto: "harnessAuto",
  system: "harnessSystem",
  managed: "harnessManaged",
  custom: "harnessCustom",
} satisfies Record<HarnessStatus["mode"], MessageKey>;

const sources = {
  configured: "harnessCustom",
  system: "harnessSystem",
  managed: "harnessManaged",
  environment: "harnessLegacyEnvironment",
  package: "harnessPackage",
} satisfies Record<NonNullable<HarnessStatus["source"]>, MessageKey>;

type Props = {
  settings: Settings;
  version: string;
  disabled: boolean;
  refresh: () => Promise<void>;
  apply: (request: HarnessRequest) => Promise<void>;
};

type FieldLabel =
  "harnessId" | "harnessLabel" | "harnessExecutable" | "harnessArgs" | "harnessModels" | "proxyUrl";
type EditorError = "harnessInvalidFields" | "couldNotLoadSettings" | "saveFailedReloadAndTryAgain";

const parseJson = (text: string): unknown => JSON.parse(text);

export function HarnessSettings({ settings, version, disabled, refresh, apply }: Props) {
  const [selection, setSelection] = useState<string>(settings.entries[0]?.status.id ?? "");
  const [creating, setCreating] = useState(false);
  const selected =
    settings.entries.find((entry) => entry.status.id === selection) ?? settings.entries[0];
  const installing = settings.entries.some((entry) => entry.status.installState === "installing");
  useEffect(() => {
    if (!installing || disabled) return;
    const timer = setInterval(() => {
      void refresh().catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [disabled, installing, refresh]);
  return (
    <Surface className="settings-group">
      <div className="settings-group-head">
        <strong>{t("harnessSettings")}</strong>
        {settings.editable && (
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled}
            onClick={() => setCreating(!creating)}
          >
            {t(creating ? "cancel" : "harnessAddAcp")}
          </button>
        )}
      </div>
      {!settings.editable && <p className="dialog-body">{t("harnessReadOnly")}</p>}
      {!creating && selected && (
        <label className="dialog-field">
          <span>{t("harness")}</span>
          <select value={selected.status.id} onChange={(e) => setSelection(e.target.value)}>
            {settings.entries.map(({ status }) => (
              <option key={status.id} value={status.id}>
                {status.label ?? status.id}
              </option>
            ))}
          </select>
        </label>
      )}
      <HarnessEditor
        key={`${version}/${creating ? "new" : selected?.status.id}`}
        entry={creating ? undefined : selected}
        disabled={disabled || !settings.editable}
        refreshBlocked={disabled}
        version={version}
        refresh={refresh}
        apply={async (request) => {
          await apply(request);
          setCreating(false);
          setSelection(request.harness.id);
        }}
      />
    </Surface>
  );
}

function HarnessEditor({
  entry,
  disabled,
  refreshBlocked,
  version,
  refresh,
  apply,
}: Pick<Props, "disabled" | "version" | "refresh" | "apply"> & {
  entry?: Settings["entries"][number];
  refreshBlocked: boolean;
}) {
  const status = entry?.status;
  const config = entry?.config;
  const custom = !status || config?.driver === "acp";
  const cursor = status?.id === "cursor";
  const [id, setId] = useState(status?.id ?? "");
  const [mode, setMode] = useState(status?.mode ?? "custom");
  const [enabled, setEnabled] = useState(config?.enabled !== false);
  const [autoUpdate, setAutoUpdate] = useState(config?.auto_update === true);
  const [label, setLabel] = useState(config?.label ?? "");
  const [executable, setExecutable] = useState(config?.executable ?? "");
  const [args, setArgs] = useState(JSON.stringify(config?.args ?? []));
  const [models, setModels] = useState(JSON.stringify(config?.models ?? []));
  const [env, setEnv] = useState("");
  const [proxyMode, setProxyMode] = useState(
    config?.proxy === false ? "direct" : config?.proxy ? "url" : "inherit",
  );
  const [proxy, setProxy] = useState(typeof config?.proxy === "string" ? config.proxy : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<EditorError>();
  const locked = disabled || busy;

  async function act(action: HarnessRequest["harness"]["action"] | "refresh") {
    setError(undefined);
    setBusy(true);
    try {
      if (action === "refresh") return await refresh();
      let request: HarnessRequest;
      try {
        const target = harnessId.parse(id.trim());
        if (!status && builtinHarnessIds.some((name) => name === target)) throw new Error();
        request = harnessRequest.parse({
          harness:
            action === "save"
              ? {
                  action,
                  version,
                  id: target,
                  config: {
                    driver: custom ? "acp" : undefined,
                    label: label.trim() || undefined,
                    mode,
                    enabled,
                    executable:
                      !cursor && mode !== "managed" ? executable.trim() || undefined : undefined,
                    args: !cursor ? parseJson(args || "[]") : undefined,
                    models: custom ? parseJson(models || "[]") : undefined,
                    proxy:
                      proxyMode === "direct"
                        ? false
                        : proxyMode === "url"
                          ? proxy.trim() || undefined
                          : undefined,
                    auto_update: autoUpdate,
                  },
                  clearProxy: proxyMode === "inherit",
                  env: env.trim() ? parseJson(env) : undefined,
                }
              : { action, version, id: target },
        });
      } catch {
        setError("harnessInvalidFields");
        return;
      }
      await apply(request);
    } catch {
      setError(action === "refresh" ? "couldNotLoadSettings" : "saveFailedReloadAndTryAgain");
    } finally {
      setBusy(false);
    }
  }

  function field(key: FieldLabel, value: string, set: (value: string) => void, type = "text") {
    return (
      <label className="dialog-field">
        <span>{t(key)}</span>
        <input type={type} value={value} onChange={(e) => set(e.target.value)} autoComplete="off" />
      </label>
    );
  }

  return (
    <>
      {status && (
        <p className="dialog-body" role="status">
          {t(
            status.installState === "installing"
              ? "harnessInstalling"
              : status.installState === "failed"
                ? "harnessInstallFailed"
                : status.code
                  ? reasonKeys[status.code]
                  : "harnessAvailable",
          )}
          {status.source && <> · {t(sources[status.source])}</>}
          {status.version && <> · {status.version}</>}
          {status.executable && (
            <>
              <br />
              <code style={{ overflowWrap: "anywhere" }}>{status.executable}</code>
            </>
          )}
        </p>
      )}
      <fieldset className="settings-group" disabled={locked} style={{ minInlineSize: 0 }}>
        {!status && field("harnessId", id, setId)}
        {field("harnessLabel", label, setLabel)}
        <label className="dialog-check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t("harnessEnabled")}
        </label>
        {!custom && (
          <label className="dialog-field">
            <span>{t("harnessMode")}</span>
            <select
              value={mode}
              onChange={(e) => {
                const value = harnessModes.find((item) => item === e.target.value);
                if (value) setMode(value);
              }}
            >
              {harnessModes
                .filter((item) => !cursor || item !== "custom")
                .map((item) => (
                  <option key={item} value={item}>
                    {t(modes[item])}
                  </option>
                ))}
            </select>
          </label>
        )}
        {!cursor && mode !== "managed" && field("harnessExecutable", executable, setExecutable)}
        {!cursor && field("harnessArgs", args, setArgs)}
        {custom && field("harnessModels", models, setModels)}
        <label className="dialog-field">
          <span>{t("harnessEnv")}</span>
          {entry?.envKeys.length ? (
            <small style={{ overflowWrap: "anywhere" }}>{entry.envKeys.join(", ")}</small>
          ) : null}
          <textarea
            value={env}
            onChange={(e) => setEnv(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <label className="dialog-field">
          <span>{t("harnessProxy")}</span>
          <select value={proxyMode} onChange={(e) => setProxyMode(e.target.value)}>
            <option value="inherit">{t("inherit")}</option>
            <option value="direct">{t("direct")}</option>
            <option value="url">{t("proxyUrl")}</option>
          </select>
        </label>
        {proxyMode === "url" && field("proxyUrl", proxy, setProxy, "password")}
        {mode === "managed" && (
          <label className="dialog-check">
            <input
              type="checkbox"
              checked={autoUpdate}
              onChange={(e) => setAutoUpdate(e.target.checked)}
            />
            {t("harnessAutoUpdate")}
          </label>
        )}
        <div className="settings-group-head">
          <button type="button" className="btn-primary" onClick={() => void act("save")}>
            {t("harnessSave")}
          </button>
          {status?.canInstall && (
            <button
              type="button"
              className="btn-secondary"
              disabled={
                status.installState === "installing" ||
                (status.source === "managed" && status.available)
              }
              onClick={() => void act("install")}
            >
              {t("harnessInstall")}
            </button>
          )}
          {status &&
            config &&
            (entry.envKeys.length > 0 ||
              Object.values(config).some((value) => value !== undefined)) && (
              <button type="button" className="btn-secondary" onClick={() => void act("remove")}>
                {t("remove")}
              </button>
            )}
        </div>
      </fieldset>
      {status && (
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || refreshBlocked}
          onClick={() => void act("refresh")}
        >
          {t("harnessProbe")}
        </button>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </>
  );
}
