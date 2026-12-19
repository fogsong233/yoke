export type LocalPayload = string | ArrayBuffer;

export interface LocalNodeBridge {
  hostId: string;
  postMessage(payload: LocalPayload): void;
  onMessage(handler: (payload: LocalPayload) => void): () => void;
  onDisconnect?(handler: () => void): () => void;
  disconnect?(): void;
  baseUrl?: string;
  token?: string;
}

type PortInjection = Pick<LocalNodeBridge, "hostId" | "baseUrl" | "token"> & { port: MessagePort };
type Loopback = { url: string; token: string };

export interface LocalNode {
  hostId: string;
  bridge?: LocalNodeBridge;
  loopback?: Loopback;
}

declare global {
  interface Window {
    __ARTEAM_LOCAL_NODE__?:
      LocalNodeBridge | PortInjection | Pick<LocalNodeBridge, "hostId" | "baseUrl" | "token">;
  }
}

function loopback(baseUrl?: string, token?: string): Loopback | undefined {
  if (!baseUrl || !token || !/^[\w.~+-]+$/.test(token)) return;
  try {
    const url = new URL(baseUrl);
    if (url.hostname !== "127.0.0.1" || url.username || url.password || url.hash) return;
    if (url.protocol === "http:") url.protocol = "ws:";
    else if (url.protocol === "https:") url.protocol = "wss:";
    if (url.protocol === "ws:" || url.protocol === "wss:") return { url: url.href, token };
  } catch {
    return;
  }
}

function fromPort(hostId: string, port: MessagePort): LocalNodeBridge {
  return {
    hostId,
    postMessage: (payload) => port.postMessage(payload),
    disconnect: () => port.close(),
    onMessage(handler) {
      const receive = ({ data }: MessageEvent<unknown>) => {
        if (typeof data === "string" || data instanceof ArrayBuffer) handler(data);
      };
      port.addEventListener("message", receive);
      port.start();
      return () => port.removeEventListener("message", receive);
    },
    onDisconnect(handler) {
      port.addEventListener("messageerror", handler);
      port.addEventListener("close", handler);
      return () => {
        port.removeEventListener("messageerror", handler);
        port.removeEventListener("close", handler);
      };
    },
  };
}

export function detectLocalNode(): LocalNode | undefined {
  if (typeof window === "undefined") return;
  const node = window.__ARTEAM_LOCAL_NODE__;
  if (!node || typeof node.hostId !== "string" || !node.hostId) return;
  const { hostId, baseUrl, token } = node;
  const bridge =
    "postMessage" in node &&
    typeof node.postMessage === "function" &&
    typeof node.onMessage === "function"
      ? node
      : "port" in node && node.port && typeof node.port.start === "function"
        ? fromPort(hostId, node.port)
        : undefined;
  const endpoint = loopback(baseUrl, token);
  if (bridge || endpoint) return { hostId, bridge, loopback: endpoint };
}

export function openLoopback(
  endpoint: Loopback,
  receive: (data: LocalPayload) => void,
  lost: () => void,
  ready: (send: (packet: LocalPayload) => void) => void,
) {
  const protocol = "arteam-surface";
  const socket = new WebSocket(endpoint.url, [protocol, "bearer." + endpoint.token]);
  socket.binaryType = "arraybuffer";
  const timer = setTimeout(lost, 4000);
  socket.onopen = () => {
    clearTimeout(timer);
    if (socket.protocol === protocol) ready((packet) => socket.send(packet));
    else lost();
  };
  socket.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === "string" || data instanceof ArrayBuffer) receive(data);
  };
  socket.onclose = socket.onerror = lost;
  return () => {
    clearTimeout(timer);
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close();
  };
}
