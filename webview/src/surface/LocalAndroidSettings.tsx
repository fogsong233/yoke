import { useState } from "react";
import { Surface } from "../ui/Surface";
import { detectLocalNode } from "./local-node";

export function LocalAndroidSettings() {
  const node = detectLocalNode();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  if (!node) return null;

  async function open() {
    setError("");
    try {
      if ((await node?.openSettings?.()) === false) throw Error();
    } catch {
      setError("暂时无法打开本机设置。");
    }
  }

  async function refresh() {
    setError("");
    try {
      const data = await node?.getStatus?.();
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
      setStatus([label, busy && "任务运行中"].filter(Boolean).join(" · ") || "本机节点可用");
    } catch {
      setError("暂时无法读取本机状态。");
    }
  }

  async function login(mode: "chatgpt" | "device") {
    setError("");
    setStatus("");
    try {
      if ((await node?.startLogin?.(mode)) === false) throw Error();
      setStatus(mode === "chatgpt" ? "已打开 ChatGPT 订阅登录。" : "已启动设备码登录。");
    } catch {
      setError(mode === "chatgpt" ? "暂时无法启动 ChatGPT 订阅登录。" : "暂时无法启动设备码登录。");
    }
  }

  const hasActions = !!(node.openSettings || node.getStatus || node.startLogin);

  return (
    <Surface className="settings-group" role="region" aria-label="本机 Android 节点">
      <div className="settings-row">
        <strong>本机 Android 节点</strong>
        <span>{node.hostId}</span>
      </div>
      {hasActions && (
        <div className="settings-local-node-actions">
          {node.openSettings && (
            <button type="button" className="btn-secondary" onClick={() => void open()}>
              打开原生设置
            </button>
          )}
          {node.getStatus && (
            <button type="button" className="btn-secondary" onClick={() => void refresh()}>
              查看状态
            </button>
          )}
          {node.startLogin && (
            <>
              <button type="button" className="btn-secondary" onClick={() => void login("chatgpt")}>
                ChatGPT 订阅登录
              </button>
              <button type="button" className="btn-secondary" onClick={() => void login("device")}>
                设备码登录
              </button>
            </>
          )}
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </Surface>
  );
}
