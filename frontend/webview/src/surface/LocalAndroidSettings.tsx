import { t as uiText, useLocale } from "../i18n";
import { useRef, useState } from "react";
import { Surface } from "../ui/Surface";
import { detectLocalNode } from "./local-node";

export function LocalAndroidSettings() {
  useLocale();
  const node = detectLocalNode();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const request = useRef(0);
  if (!node) return null;

  async function open() {
    const id = ++request.current;
    setError("");
    setStatus("");
    try {
      if ((await node?.openSettings?.()) === false) throw Error();
    } catch {
      if (request.current === id) setError(uiText("couldNotOpenLocalSettings"));
    }
  }

  async function refresh() {
    const id = ++request.current;
    setError("");
    setStatus("");
    try {
      const data = await node?.getStatus?.();
      if (request.current !== id) return;
      if (!data || typeof data !== "object") throw Error();
      const center = "center" in data ? data.center : undefined;
      const label =
        center &&
        typeof center === "object" &&
        "label" in center &&
        typeof center.label === "string"
          ? center.label
          : "";
      const busy = "busy" in data && data.busy === true;
      const permissions = "permissions" in data ? data.permissions : undefined;
      const projection =
        permissions &&
        typeof permissions === "object" &&
        "projection" in permissions &&
        typeof permissions.projection === "boolean"
          ? permissions.projection
            ? uiText("sharing")
            : uiText("onDemandSharing")
          : "";
      setStatus(
        [label, projection, busy && uiText("taskRunning")].filter(Boolean).join(" · ") ||
          uiText("localNodeAvailable"),
      );
    } catch {
      if (request.current === id) setError(uiText("couldNotReadLocalStatus"));
    }
  }

  async function login(mode: "chatgpt" | "device") {
    const id = ++request.current;
    setError("");
    setStatus("");
    try {
      if ((await node?.startLogin?.(mode)) === false) throw Error();
      if (request.current !== id) return;
      setStatus(
        mode === "chatgpt" ? uiText("openedChatgptSignIn") : uiText("startedDeviceCodeSignIn"),
      );
    } catch {
      if (request.current === id)
        setError(
          mode === "chatgpt"
            ? uiText("couldNotStartChatgptSignIn")
            : uiText("couldNotStartDeviceCodeSignIn"),
        );
    }
  }

  return (
    <Surface
      className="settings-group settings-local-node"
      role="region"
      aria-label={uiText("localAndroidNode")}
    >
      <div className="settings-local-node-header">
        <div>
          <strong>{uiText("localAndroidNode")}</strong>
          <bdi title={node.hostId}>{node.hostId}</bdi>
        </div>
        {node.openSettings && (
          <button type="button" className="btn-secondary" onClick={() => void open()}>
            {uiText("openNativeSettings")}
          </button>
        )}
      </div>
      {node.getStatus && (
        <button type="button" onClick={() => void refresh()}>
          {uiText("checkStatus")}
        </button>
      )}
      {node.startLogin && (
        <>
          <button type="button" onClick={() => void login("chatgpt")}>
            {uiText("signInWithChatgpt")}
          </button>
          <button type="button" onClick={() => void login("device")}>
            {uiText("signInWithADeviceCode")}
          </button>
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </Surface>
  );
}
