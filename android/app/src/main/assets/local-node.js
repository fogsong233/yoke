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
  let lastReportedLight = null;
  let themeSyncScheduled = false;

  function signal(kind, value, mode, extra) {
    const frame =
      extra === undefined
        ? [kind, documentId, value, mode]
        : [kind, documentId, value, mode, extra];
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
      try {
        signal("downloadAbort", id);
      } catch (_) {}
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

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (target && interceptAnchor(target)) {
        event.preventDefault();
      }
    },
    true,
  );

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

  function parseCssColor(raw) {
    if (!raw || typeof raw !== "string") return null;
    const text = raw.trim().toLowerCase();
    if (!text || text === "transparent" || text === "none") return null;
    const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
      const value = hex[1];
      if (value.length === 3) {
        return [
          parseInt(value[0] + value[0], 16),
          parseInt(value[1] + value[1], 16),
          parseInt(value[2] + value[2], 16),
          1,
        ];
      }
      const r = parseInt(value.slice(0, 2), 16);
      const g = parseInt(value.slice(2, 4), 16);
      const b = parseInt(value.slice(4, 6), 16);
      const a = value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1;
      return a <= 0.01 ? null : [r, g, b, a];
    }
    const rgb = text.match(
      /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/,
    );
    if (rgb) {
      const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
      if (!Number.isFinite(a) || a <= 0.01) return null;
      return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), a];
    }
    return null;
  }

  function detectLightTheme() {
    try {
      const metas = document.querySelectorAll('meta[name="theme-color"]');
      let chosenMeta = null;
      for (const meta of metas) {
        const media = meta.getAttribute("media");
        if (!media || (window.matchMedia && window.matchMedia(media).matches)) {
          chosenMeta = meta.getAttribute("content");
        }
      }
      let color = parseCssColor(chosenMeta);
      if (!color && document.body) {
        color = parseCssColor(getComputedStyle(document.body).backgroundColor);
      }
      if (!color && document.documentElement) {
        color = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
      }
      if (color) {
        const luminance = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255;
        return luminance > 0.55;
      }
      if (document.documentElement) {
        const scheme = (getComputedStyle(document.documentElement).colorScheme || "")
          .trim()
          .toLowerCase();
        if (scheme === "light") return true;
        if (scheme === "dark") return false;
      }
    } catch (_) {}
    return null;
  }

  function syncSystemBars(force) {
    if (closed || document.hidden) return;
    const isLight = detectLightTheme();
    if (isLight === null) return;
    if (!force && isLight === lastReportedLight) return;
    lastReportedLight = isLight;
    try {
      signal("systemBars", isLight);
    } catch (_) {}
  }

  function scheduleSystemBarsSync(force) {
    if (document.hidden) return;
    if (force) lastReportedLight = null;
    if (themeSyncScheduled) return;
    themeSyncScheduled = true;
    const run = () => {
      themeSyncScheduled = false;
      syncSystemBars(false);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function startThemeObserver() {
    syncSystemBars(true);
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => scheduleSystemBarsSync(false));
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-scheme"],
      });
    }
    if (document.head) {
      observer.observe(document.head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["content", "media", "name"],
      });
    }
    if (window.matchMedia) {
      const media = window.matchMedia("(prefers-color-scheme: light)");
      if (media.addEventListener)
        media.addEventListener("change", () => scheduleSystemBarsSync(false));
    }
  }

  port.onmessage = ({ data }) => {
    const [kind, payload, seq] = JSON.parse(data);
    if (kind === "disconnect") {
      lost();
    } else if (kind === "ready") {
      ready = true;
      scheduleSystemBarsSync(true);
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
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startThemeObserver, { once: true });
  } else {
    startThemeObserver();
  }
  window.addEventListener("load", () => scheduleSystemBarsSync(false));
  document.addEventListener("visibilitychange", () => scheduleSystemBarsSync(true));
  window.addEventListener("pageshow", () => {
    if (closed || !ready) {
      closed = false;
      ready = false;
      signal("ready");
    }
    scheduleSystemBarsSync(true);
  });
  window.addEventListener("pagehide", disconnect);
})();
