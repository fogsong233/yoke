(() => {
  "use strict";

  const bootstrap = document.currentScript;
  const nonce = bootstrap.nonce;
  bootstrap.remove();
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const imageTypes = {
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    ico: "image/x-icon",
    woff: "font/woff",
    woff2: "font/woff2",
    ttf: "font/ttf",
  };

  function protectDocument() {
    // Chromium can open connections for resource hints outside the CSP fetch checks.
    // The entry's approved styles and scripts are materialized before guest code runs.
    const tags = "applet|base|embed|fencedframe|frame|iframe|link|meta|object|portal|script";
    const reservedTag = RegExp.prototype.exec.bind(
      new RegExp("^(?:[^:]*:)?(?:" + tags + ")$", "i"),
    );
    const reservedMarkup = RegExp.prototype.exec.bind(
      new RegExp("<(?:[^\\s<>/]+:)?(?:" + tags + ")(?=[\\s/>])", "i"),
    );
    const toString = String;
    const markup = (source) => {
      const body = toString(source);
      if (reservedMarkup(body)) throw TypeError("Declare web app resources in the approved entry");
      return body;
    };
    const tag = (name) => {
      if (name === null) return name;
      const element = toString(name);
      if (reservedTag(element)) throw TypeError("Declare web app resources in the approved entry");
      return element;
    };
    const apply = Reflect.apply;
    function guard(target, name, check, index = 0) {
      const original = target[name];
      if (typeof original !== "function") return;
      Object.defineProperty(target, name, {
        configurable: false,
        writable: false,
        value: function (...args) {
          if (index < args.length) args[index] = check(args[index]);
          return apply(original, this, args);
        },
      });
    }
    // Trusted Types covers HTML parsing sinks. These factories and sanitized
    // HTML APIs can create elements without invoking the default policy.
    trustedTypes.createPolicy("default", { createHTML: markup });
    guard(Document.prototype, "createElement", tag);
    guard(Document.prototype, "createElementNS", tag, 1);
    guard(DOMImplementation.prototype, "createDocument", tag, 1);
    guard(Document, "parseHTML", markup);
    guard(Element.prototype, "setHTML", markup);
    guard(ShadowRoot.prototype, "setHTML", markup);
    for (const name of ["open", "write", "writeln"])
      Object.defineProperty(Document.prototype, name, {
        configurable: false,
        writable: false,
        value: undefined,
      });
  }

  function start(port, { bundle, patch, theme }) {
    const template = document.createElement("template");
    if (!window.trustedTypes) {
      document.body.append("Update your browser or WebView to open this web app.");
      port.close();
      return;
    }
    const trusted = trustedTypes.createPolicy("yoke-runtime", {
      createHTML: (source) => source,
      createScript: (source) => source,
    });
    const post = port.postMessage.bind(port);
    const close = port.close.bind(port);
    const assets = bundle.assets;
    const root = "https://widget.invalid/";
    const entry = new URL(bundle.entry, root);
    const localPath = (file, base = entry) => {
      if (
        typeof file !== "string" ||
        file.length > 260 ||
        /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(file.trim())
      )
        return;
      const url = new URL(file, base);
      const path = url.pathname.slice(1);
      if (url.origin === entry.origin && Object.hasOwn(assets, path)) return path;
    };
    const decode = atob.bind(window);
    const bytes = (path) => Uint8Array.from(decode(assets[path]), (char) => char.charCodeAt(0));
    const decoder = new TextDecoder();
    const read = (path) => decoder.decode(bytes(path));
    const dataUrl = (file, base) => {
      if (file.startsWith("#")) return file;
      const path = localPath(file, base);
      const extension = path?.split(".").pop().toLowerCase();
      return extension && Object.hasOwn(imageTypes, extension)
        ? "data:" + imageTypes[extension] + ";base64," + assets[path]
        : "";
    };
    const css = (body, base) =>
      body.replace(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gi, (_, url) => {
        try {
          return 'url("' + dataUrl(url, base) + '")';
        } catch {
          return 'url("")';
        }
      });

    const pending = new Map();
    const patches = new Set();
    const themes = new Set();
    let next = 0;
    const rpc = (method, args) =>
      new Promise((resolve, reject) => {
        if (pending.size >= 16) return reject(Error("Too many pending requests"));
        const id = ++next;
        const message = stringify({ type: "rpc", id, method, args });
        if (message.length > 140_000) return reject(Error("Request is too large"));
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("Host request timed out"));
        }, 90_000);
        pending.set(id, { resolve, reject, timer });
        try {
          post(message);
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    const subscribe = (listeners, fn, value) => {
      if (typeof fn !== "function") throw TypeError("Expected a callback");
      listeners.add(fn);
      if (value !== undefined) fn(value);
      return () => listeners.delete(fn);
    };
    const api = Object.freeze({
      call: (action, payload) => rpc("call", [action, payload]),
      sendChat: (text, opts) => rpc("sendChat", [text, opts]),
      onPatch: (fn) => subscribe(patches, fn, patch),
      theme: Object.freeze({
        get mode() {
          return theme.mode;
        },
        get tokens() {
          return theme.tokens;
        },
        subscribe: (fn) => subscribe(themes, fn, theme),
      }),
    });

    const LocalResponse = Response;
    Object.defineProperties(window, {
      yoke: { value: api },
      arteam: { value: api },
      fetch: {
        configurable: false,
        writable: false,
        value: Object.freeze(async (file) => {
          const path = localPath(file);
          if (!path) throw Error("Asset is outside this web app");
          return new LocalResponse(bytes(path));
        }),
      },
    });
    // CSP governs resource loading. WebRTC does not use the resource loader.
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"])
      Object.defineProperty(window, name, {
        configurable: false,
        writable: false,
        value: undefined,
      });

    const applyTheme = (value) => {
      theme = Object.freeze({ mode: value.mode, tokens: Object.freeze(value.tokens) });
      const { style, dataset } = document.documentElement;
      dataset.theme = theme.mode;
      style.colorScheme = theme.mode;
      for (const [key, token] of Object.entries(theme.tokens))
        style.setProperty("--yoke-" + key, token);
    };
    const publish = (listeners, value) => {
      for (const fn of [...listeners]) {
        try {
          fn(value);
        } catch (error) {
          console.error(error);
        }
      }
    };
    applyTheme(theme);
    port.onmessage = ({ data }) => {
      const message = parse(data);
      switch (message.type) {
        case "reply": {
          const request = pending.get(message.id);
          if (!request) return;
          pending.delete(message.id);
          clearTimeout(request.timer);
          if (message.error) request.reject(Error(message.error));
          else request.resolve(message.value);
          break;
        }
        case "patch":
          patch = message.value;
          publish(patches, patch);
          break;
        case "theme":
          applyTheme(message.value);
          publish(themes, theme);
          break;
      }
    };
    addEventListener("pagehide", close, { once: true });
    document.addEventListener("submit", (event) => event.preventDefault(), true);
    document.addEventListener(
      "click",
      (event) => {
        const link = event.target.closest?.("a[href], area[href]");
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute("href");
        if (href.startsWith("#")) document.getElementById(href.slice(1))?.scrollIntoView();
      },
      true,
    );

    const scripts = [];
    template.innerHTML = trusted.createHTML(read(bundle.entry));
    function prepare(parent, execute) {
      for (const node of [...parent.children]) {
        const tag = node.localName;
        if (tag === "script") {
          const type = node.getAttribute("type")?.trim().toLowerCase();
          const src = node.getAttribute("src");
          const path = localPath(src);
          if (execute && (!type || ["text/javascript", "application/javascript"].includes(type))) {
            if (path && /\.m?js$/i.test(path)) scripts.push(read(path));
            else if (src === null) scripts.push(node.textContent);
          }
          node.remove();
          continue;
        }
        if (tag === "link") {
          const path = localPath(node.getAttribute("href"));
          if (node.getAttribute("rel")?.toLowerCase() === "stylesheet" && path?.endsWith(".css")) {
            const sheet = document.createElement("style");
            sheet.media = node.media;
            sheet.textContent = css(read(path), new URL(path, root));
            node.replaceWith(sheet);
          } else node.remove();
          continue;
        }
        // Keep navigation and document policy under the host's control.
        if (
          [
            "applet",
            "base",
            "embed",
            "fencedframe",
            "frame",
            "iframe",
            "meta",
            "object",
            "portal",
          ].includes(tag)
        ) {
          node.remove();
          continue;
        }
        if (tag === "style") node.textContent = css(node.textContent, entry);
        for (const attr of [...node.attributes]) {
          const { name, localName, value } = attr;
          if (localName === "style") attr.value = css(value, entry);
          else if (["src", "poster", "background"].includes(localName)) {
            const url = dataUrl(value, entry);
            if (url) attr.value = url;
            else node.removeAttribute(name);
          } else if (localName === "href" && tag === "image") {
            const url = dataUrl(value, entry);
            if (url) attr.value = url;
            else node.removeAttribute(name);
          } else if (
            (localName === "href" && !value.startsWith("#")) ||
            localName.startsWith("on") ||
            ["action", "formaction", "ping", "srcdoc", "srcset", "target"].includes(localName)
          ) {
            node.removeAttribute(name);
          }
        }
        prepare(node, execute);
        if (tag === "template" && node.content) prepare(node.content, false);
      }
    }
    // The template keeps the entry inert while local resources are materialized.
    prepare(template.content, true);
    document.body.append(template.content);
    // Capture the DOM operations before handing control to approved scripts.
    const append = document.body.append.bind(document.body);
    const create = document.createElement.bind(document);
    protectDocument();
    addEventListener(
      "error",
      (event) => {
        if (event instanceof ErrorEvent) append("Web app script failed.");
      },
      { once: true },
    );
    for (const source of scripts) {
      const script = create("script");
      script.nonce = nonce;
      script.text = trusted.createScript(source);
      append(script);
      script.remove();
    }
  }

  function connect(event) {
    if (event.data !== "yoke-web-app" || event.ports.length !== 1) return;
    // The enclosing Web frame forwards the host port once.
    // Android posts it to the top-level in-memory WebView document.
    if (parent !== window && event.source !== parent) return;
    removeEventListener("message", connect);
    const port = event.ports[0];
    port.onmessage = ({ data }) => {
      try {
        start(port, parse(data));
      } catch {
        document.body.append("Unable to open this web app.");
        port.close();
      }
    };
    port.postMessage(stringify({ type: "ready" }));
  }
  addEventListener("message", connect);
})();
