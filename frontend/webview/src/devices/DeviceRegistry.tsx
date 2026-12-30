import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { HostInfo } from "../state/useServer";
import { PairingCode } from "./PairingCode";
import { Surface } from "../ui/Surface";
import "./device-registry.css";

export interface RegisteredNode {
  id: string;
  label: string | null;
  source: "secret" | "dynamic";
  createdAt: number | null;
  connected: boolean;
}

interface IssuedCredentials {
  id: string;
  label: string | null;
  token: string;
  createdAt: number;
}

const NODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isValidNodeId(id: string) {
  return NODE_ID_RE.test(id) && id !== "local" && !Object.hasOwn(Object.prototype, id);
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall back to execCommand when clipboard permissions are unavailable.
  }
  try {
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    const ok = document.execCommand("copy");
    input.remove();
    return ok;
  } catch {
    return false;
  }
}

export function DeviceRegistry({ hosts }: { hosts?: HostInfo[] }) {
  useLocale();
  const [status, setStatus] = useState<"loading" | "ready" | "unsupported" | "error">("loading");
  const [nodes, setNodes] = useState<RegisteredNode[]>([]);
  const [error, setError] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [label, setLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [issued, setIssued] = useState<IssuedCredentials | null>(null);
  const [copiedField, setCopiedField] = useState<"url" | "id" | "token" | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadNodes = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("api/registered-nodes", {
        method: "GET",
        redirect: "error",
        signal,
      });
      if (res.status === 404) {
        setStatus("unsupported");
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || uiText("couldNotLoadRegisteredDevices"));
        setStatus((prev) => (prev === "ready" ? "ready" : "error"));
        return;
      }
      const data = (await res.json()) as { supported?: boolean; nodes?: RegisteredNode[] };
      if (!data?.supported || !Array.isArray(data.nodes)) {
        setStatus("unsupported");
        return;
      }
      setNodes(data.nodes);
      setError("");
      setStatus("ready");
    } catch {
      if (signal?.aborted) return;
      setError(uiText("couldNotLoadRegisteredDevices"));
      setStatus((prev) => (prev === "ready" ? "ready" : "error"));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadNodes(controller.signal);
    return () => controller.abort();
  }, [loadNodes]);

  if (status === "unsupported") return null;

  const trimmedId = deviceId.trim();
  const idInvalid = trimmedId.length > 0 && !isValidNodeId(trimmedId);
  const centerUrl = typeof window !== "undefined" ? window.location.origin : "";

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (submitting || !trimmedId || !isValidNodeId(trimmedId)) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("api/registered-nodes", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: trimmedId,
          ...(label.trim() ? { label: label.trim() } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<IssuedCredentials> & {
        error?: string;
      };
      if (!res.ok || !body.id || !body.token) {
        setError(body.error || uiText("couldNotAddDevice"));
        return;
      }
      setIssued({
        id: body.id,
        label: body.label ?? null,
        token: body.token,
        createdAt: body.createdAt ?? Date.now(),
      });
      setCopiedField(null);
      setDeviceId("");
      setLabel("");
      await loadNodes();
    } catch {
      setError(uiText("couldNotAddDevice"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(id: string) {
    if (revokingId) return;
    setRevokingId(id);
    setError("");
    try {
      const res = await fetch(`api/registered-nodes/${encodeURIComponent(id)}`, {
        method: "DELETE",
        redirect: "error",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || "Could not revoke device.");
        return;
      }
      setConfirmRevokeId(null);
      setIssued((prev) => (prev?.id === id ? null : prev));
      await loadNodes();
    } catch {
      setError("Could not revoke device.");
    } finally {
      setRevokingId(null);
    }
  }

  async function handleCopy(field: "url" | "id" | "token", value: string) {
    if (await copyText(value)) {
      setCopiedField(field);
    }
  }

  return (
    <div className="device-registry">
      <p className="dialog-body">{uiText("registerExecutionDevicesForThisCenterOr")}</p>

      {status === "loading" && <p className="dialog-body">{uiText("loadingDevices")}</p>}

      {error && (
        <div role="alert" className="device-registry-alert">
          <span>{error}</span>
          {status === "error" && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setStatus("loading");
                setError("");
                void loadNodes();
              }}
            >
              {uiText("retry")}
            </button>
          )}
        </div>
      )}

      {status === "ready" && (
        <>
          <form className="device-registry-form" onSubmit={(e) => void handleAdd(e)}>
            <div className="device-registry-inputs">
              <label className="dialog-field">
                <span>{uiText("deviceId")}</span>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="android-phone"
                  value={deviceId}
                  disabled={submitting}
                  onChange={(e) => setDeviceId(e.target.value)}
                />
              </label>
              <label className="dialog-field">
                <span>{uiText("labelOptional")}</span>
                <input
                  type="text"
                  autoComplete="off"
                  placeholder={uiText("myPhone")}
                  maxLength={128}
                  value={label}
                  disabled={submitting}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
            </div>
            {idInvalid && (
              <p className="device-registry-hint" role="alert">
                {uiText("use164LettersDigitsUnderscoresOr")}
              </p>
            )}
            <div className="device-registry-submit">
              <button
                type="submit"
                className="btn-primary"
                disabled={submitting || !trimmedId || idInvalid}
              >
                {submitting ? uiText("adding") : uiText("addDevice")}
              </button>
            </div>
          </form>

          {issued && (
            <Surface
              className="device-registry-issued"
              role="region"
              aria-label={uiText("deviceCredentials")}
            >
              <div className="device-registry-issued-header">
                <strong>{uiText("deviceCredentials")}</strong>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setIssued(null);
                    setCopiedField(null);
                  }}
                >
                  {uiText("close")}
                </button>
              </div>
              <p className="device-registry-warning">{uiText("saveThisTokenNowItCannotBe")}</p>
              <div className="device-registry-cred-row">
                <span className="device-registry-cred-label">{uiText("centerUrl")}</span>
                <code className="device-registry-cred-value">{centerUrl}</code>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleCopy("url", centerUrl)}
                >
                  {copiedField === "url" ? uiText("copied") : uiText("copy")}
                </button>
              </div>
              <div className="device-registry-cred-row">
                <span className="device-registry-cred-label">{uiText("deviceId")}</span>
                <code className="device-registry-cred-value">{issued.id}</code>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleCopy("id", issued.id)}
                >
                  {copiedField === "id" ? uiText("copied") : uiText("copy")}
                </button>
              </div>
              <div className="device-registry-cred-row">
                <span className="device-registry-cred-label">{uiText("deviceToken")}</span>
                <code className="device-registry-cred-value" data-testid="issued-device-token">
                  {issued.token}
                </code>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleCopy("token", issued.token)}
                >
                  {copiedField === "token" ? uiText("copied") : uiText("copyToken")}
                </button>
              </div>
              <PairingCode url={centerUrl} id={issued.id} token={issued.token} />
            </Surface>
          )}

          <div className="device-registry-list">
            {nodes.length === 0 ? (
              <p className="dialog-body">{uiText("noDevicesRegisteredYet")}</p>
            ) : (
              nodes.map((node) => {
                const live = hosts?.find((h) => h.id === node.id);
                const online = live ? live.connected : node.connected;
                const confirming = confirmRevokeId === node.id;
                const revoking = revokingId === node.id;
                return (
                  <div key={node.id} className="device-registry-item">
                    <div className="device-registry-meta">
                      <div className="device-registry-name-row">
                        <span
                          className="device-registry-dot"
                          data-online={online}
                          title={online ? uiText("online2") : uiText("offline4")}
                          aria-label={online ? uiText("online2") : uiText("offline4")}
                        />
                        <strong className="device-registry-id">{node.id}</strong>
                        <span className="device-registry-badge" data-source={node.source}>
                          {node.source === "secret" ? uiText("secret") : uiText("dynamic")}
                        </span>
                      </div>
                      {node.label && <div className="device-registry-label">{node.label}</div>}
                    </div>
                    <div className="device-registry-actions">
                      {node.source === "dynamic" &&
                        (confirming ? (
                          <>
                            <button
                              type="button"
                              className="btn-secondary device-registry-danger"
                              disabled={revoking}
                              onClick={() => void handleRevoke(node.id)}
                            >
                              {revoking ? uiText("revoking") : uiText("confirmRevoke")}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={revoking}
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              {uiText("cancel")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={revokingId !== null}
                            onClick={() => setConfirmRevokeId(node.id)}
                          >
                            {uiText("revoke")}
                          </button>
                        ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
