(() => {
  if (window.top !== window || window.__ARTEAM_LOCAL_NODE__) return;
  const port = window.arteamNative;
  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const messages = new Set();
  const disconnects = new Set();
  let closed = false;
  let ready = false;

  function signal(kind, value) {
    port.postMessage(JSON.stringify([kind, documentId, value]));
  }

  function lost() {
    if (closed) return;
    closed = true;
    for (const handler of disconnects) handler();
  }

  port.onmessage = ({ data }) => {
    const [kind, payload, seq] = JSON.parse(data);
    if (kind === "disconnect") {
      lost();
    } else if (kind === "ready") {
      ready = true;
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
  window.addEventListener("pagehide", () => {
    signal("close");
    lost();
  });
})();
