(() => {
  if (window.top !== window || window.__ARTEAM_LOCAL_NODE__) return;
  const port = window.arteamNative;
  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const messages = new Set();
  const disconnects = new Set();
  const requests = new Map();
  let closed = false;
  let ready = false;
  let requestId = 0;

  function signal(kind, value, mode) {
    port.postMessage(JSON.stringify([kind, documentId, value, mode]));
  }

  function nativeRequest(kind, mode) {
    if (closed) return Promise.reject(new Error("Android Node is disconnected"));
    if (requests.size >= 16) return Promise.reject(new Error("Android Node is busy"));
    const id = ++requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error("Android Node did not respond"));
      }, 6000);
      requests.set(id, { resolve, reject, timer });
      try {
        signal(kind, id, mode);
      } catch (error) {
        clearTimeout(timer);
        requests.delete(id);
        reject(error);
      }
    });
  }

  function lost() {
    if (closed) return;
    closed = true;
    for (const { reject, timer } of requests.values()) {
      clearTimeout(timer);
      reject(new Error("Android Node is disconnected"));
    }
    requests.clear();
    for (const handler of disconnects) handler();
  }

  function disconnect() {
    if (closed) return;
    try {
      signal("close");
    } finally {
      lost();
    }
  }

  port.onmessage = ({ data }) => {
    const [kind, payload, seq] = JSON.parse(data);
    if (kind === "disconnect") {
      lost();
    } else if (kind === "ready") {
      ready = true;
    } else if (!closed && kind === "native") {
      const request = requests.get(payload);
      if (!request) return;
      requests.delete(payload);
      clearTimeout(request.timer);
      request.resolve(seq);
    } else if (!closed && (kind === "data" || kind === "frame")) {
      try {
        for (const handler of messages) handler(payload);
      } finally {
        if (kind === "frame") signal("ack", seq);
      }
    }
  };

  Object.defineProperty(window, "__ARTEAM_LOCAL_NODE__", {
    value: Object.freeze({
      hostId: __ARTEAM_HOST_ID__,
      openSettings: () => nativeRequest("openSettings"),
      getStatus: () => nativeRequest("status"),
      startLogin: (mode) => nativeRequest("startLogin", mode),
      disconnect,
      postMessage(payload) {
        if (closed) throw new Error("Android Node is disconnected");
        if (typeof payload === "string") {
          if (payload.length > 196608) throw new Error("Android Node message is too large");
          signal("text", payload);
        } else if (payload instanceof ArrayBuffer) {
          if (payload.byteLength > 196608) throw new Error("Android Node message is too large");
          const bytes = new Uint8Array(payload);
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 8192) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
          }
          signal("binary", btoa(binary));
        }
      },
      onMessage(handler) {
        messages.add(handler);
        return () => messages.delete(handler);
      },
      onDisconnect(handler) {
        disconnects.add(handler);
        return () => disconnects.delete(handler);
      },
    }),
  });

  signal("ready");
  window.addEventListener("pageshow", () => {
    if (closed || !ready) {
      closed = false;
      ready = false;
      signal("ready");
    }
  });
  window.addEventListener("pagehide", disconnect);
})();
