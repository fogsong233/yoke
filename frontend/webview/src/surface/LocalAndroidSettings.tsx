import { useRef, useState } from "react";
import { Surface } from "../ui/Surface";
import { detectLocalNode } from "./local-node";

export function LocalAndroidSettings() {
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
      if (request.current === id) setError("Could not open local settings.");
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
            ? "Sharing"
            : "On-demand sharing"
          : "";
      setStatus(
        [label, projection, busy && "Task running"].filter(Boolean).join(" · ") ||
          "Local node available",
      );
    } catch {
      if (request.current === id) setError("Could not read local status.");
    }
  }

  async function login(mode: "chatgpt" | "device") {
    const id = ++request.current;
    setError("");
    setStatus("");
    try {
      if ((await node?.startLogin?.(mode)) === false) throw Error();
      if (request.current !== id) return;
      setStatus(mode === "chatgpt" ? "Opened ChatGPT sign-in." : "Started device code sign-in.");
    } catch {
      if (request.current === id)
        setError(
          mode === "chatgpt"
            ? "Could not start ChatGPT sign-in."
            : "Could not start device code sign-in.",
        );
    }
  }

  return (
    <Surface
      className="settings-group settings-local-node"
      role="region"
      aria-label="Local Android node"
    >
      <div className="settings-local-node-header">
        <div>
          <strong>Local Android node</strong>
          <bdi title={node.hostId}>{node.hostId}</bdi>
        </div>
        {node.openSettings && (
          <button type="button" className="btn-secondary" onClick={() => void open()}>
            Open native settings
          </button>
        )}
      </div>
      {node.getStatus && (
        <button type="button" onClick={() => void refresh()}>
          Check status
        </button>
      )}
      {node.startLogin && (
        <>
          <button type="button" onClick={() => void login("chatgpt")}>
            Sign in with ChatGPT
          </button>
          <button type="button" onClick={() => void login("device")}>
            Sign in with a device code
          </button>
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </Surface>
  );
}
