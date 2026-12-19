(() => {
  if (window.top !== window || window.__ARTEAM_LOCAL_NODE__) return;
  const port = window.arteamNative;
  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const messages = new Set();
  const disconnects = new Set();
  const requests = new Map();
  const activeBlobDownloads = new Set();
  const pendingRevokes = new Map();
  let closed = false;
  let ready = false;
  let requestId = 0;
  let downloadSeq = 0;

  function signal(kind, value, mode, extra) {
    const frame = extra === undefined ? [kind, documentId, value, mode] : [kind, documentId, value, mode, extra];
    port.postMessage(JSON.stringify(frame));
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

  function bytesToBase64(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  }

  async function streamBlobToNative(url, suggestedName, suggestedMime) {
    if (activeBlobDownloads.has(url)) return;
    activeBlobDownloads.add(url);
    const id = `dl-${++downloadSeq}-${Date.now()}`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const mime = (blob.type || suggestedMime || "application/octet-stream").trim();
      const fileName = (suggestedName || "").trim();
      signal("downloadStart", id, fileName, mime);
      const chunkSize = 131072;
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const buf = await blob.slice(offset, offset + chunkSize).arrayBuffer();
        signal("downloadChunk", id, bytesToBase64(new Uint8Array(buf)));
      }
      signal("downloadEnd", id);
    } catch (_) {
      try { signal("downloadAbort", id); } catch (_) {}
    } finally {
      activeBlobDownloads.delete(url);
      const revoke = pendingRevokes.get(url);
      if (revoke) {
        pendingRevokes.delete(url);
        revoke();
      }
    }
  }

  // Keep blob URLs alive briefly if a page immediately calls URL.revokeObjectURL right after anchor.click().
  const originalRevoke = URL.revokeObjectURL ? URL.revokeObjectURL.bind(URL) : null;
  if (originalRevoke) {
    URL.revokeObjectURL = (url) => {
      if (typeof url === "string" && activeBlobDownloads.has(url)) {
        pendingRevokes.set(url, () => originalRevoke(url));
        return;
      }
      originalRevoke(url);
    };
  }

  function interceptAnchor(anchor) {
    if (!anchor || anchor.tagName !== "A") return false;
    const href = anchor.getAttribute("href") || anchor.href || "";
    if (!anchor.hasAttribute("download") && !href.startsWith("blob:")) return false;
    if (href.startsWith("blob:") || href.startsWith("data:")) {
      streamBlobToNative(href, anchor.getAttribute("download") || "", "");
      return true;
    }
    return false;
  }

  document.addEventListener("click", (event) => {
    const target = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (target && interceptAnchor(target)) {
      event.preventDefault();
    }
  }, true);

  const originalAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (interceptAnchor(this)) return;
    return originalAnchorClick.apply(this, arguments);
  };

  Object.defineProperty(window, "__arteamFetchBlobDownload", {
    value: (url, fileName, mimeType) => {
      if (typeof url === "string" && (url.startsWith("blob:") || url.startsWith("data:"))) {
        streamBlobToNative(url, fileName || "", mimeType || "");
      }
    },
  });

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
          signal("binary", bytesToBase64(new Uint8Array(payload)));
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
