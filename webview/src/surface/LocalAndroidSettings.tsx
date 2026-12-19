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
      if (request.current === id) setError("暂时无法打开本机设置。");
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
            ? "共享中"
            : "按需共享"
          : "";
      setStatus(
        [label, projection, busy && "任务运行中"].filter(Boolean).join(" · ") || "本机节点可用",
      );
    } catch {
      if (request.current === id) setError("暂时无法读取本机状态。");
    }
  }

  async function login(mode: "chatgpt" | "device") {
    const id = ++request.current;
    setError("");
    setStatus("");
    try {
      if ((await node?.startLogin?.(mode)) === false) throw Error();
      if (request.current !== id) return;
      setStatus(mode === "chatgpt" ? "已打开 ChatGPT 订阅登录。" : "已启动设备码登录。");
    } catch {
      if (request.current === id)
        setError(
          mode === "chatgpt" ? "暂时无法启动 ChatGPT 订阅登录。" : "暂时无法启动设备码登录。",
        );
    }
  }

  return (
    <Surface
      className="settings-group settings-local-node"
      role="region"
      aria-label="本机 Android 节点"
    >
      <div className="settings-local-node-header">
        <div>
          <strong>本机 Android 节点</strong>
          <bdi title={node.hostId}>{node.hostId}</bdi>
        </div>
        {node.openSettings && (
          <button type="button" className="btn-secondary" onClick={() => void open()}>
            打开原生设置
          </button>
        )}
      </div>
      {node.getStatus && (
        <button type="button" onClick={() => void refresh()}>
          查看状态
        </button>
      )}
      {node.startLogin && (
        <>
          <button type="button" onClick={() => void login("chatgpt")}>
            ChatGPT 订阅登录
          </button>
          <button type="button" onClick={() => void login("device")}>
            设备码登录
          </button>
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </Surface>
  );
}
