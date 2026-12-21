(() => {
  "use strict";

  const htmlTags = new Set(
    "a article aside b blockquote br button caption code dd details div dl dt em fieldset figure figcaption footer form h1 h2 h3 h4 h5 h6 header hr i img input label legend li main meter nav ol optgroup option p pre progress section select small span strong sub summary sup table tbody td textarea tfoot th thead tr u ul".split(
      " ",
    ),
  );
  const svgTags = new Set("svg g circle ellipse line path polygon polyline rect text".split(" "));
  const attrs = new Set(
    "id class style title role hidden tabindex dir lang alt width height name value placeholder checked disabled readonly multiple min max step minlength maxlength rows cols for selected open colspan rowspan scope viewbox fill stroke stroke-width opacity transform d points x x1 x2 y y1 y2 cx cy rx ry r text-anchor".split(
      " ",
    ),
  );
  const inputTypes = new Set(
    "button checkbox color date number radio range search text".split(" "),
  );
  const events = new Set("click input change submit keydown keyup".split(" "));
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

  // This function runs in a dedicated blob Worker. Its inherited CSP denies connections.
  // The Worker owns app code and data. Only this document owns real DOM elements.
  function guest(initial) {
    const send = postMessage.bind(globalThis);
    const pending = new Map();
    const patches = new Set();
    const themes = new Set();
    const listeners = new Map();
    const values = new Map(Object.entries(initial.values));
    let snapshot = initial.patch;
    let theme = initial.theme;
    let next = 0;
    let nextElement = 0;

    const rpc = (method, args) =>
      new Promise((resolve, reject) => {
        if (pending.size >= 16) return reject(Error("Too many pending requests"));
        const id = ++next;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("Host request timed out"));
        }, 90_000);
        pending.set(id, { resolve, reject, timer });
        try {
          send({ type: "rpc", id, method, args });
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
      onPatch: (fn) => subscribe(patches, fn, snapshot),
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
    Object.defineProperties(globalThis, {
      window: { value: globalThis },
      yoke: { value: api },
      arteam: { value: api },
    });

    const dom = (op, target, ...args) => send({ type: "dom", op, target, args });
    const references = new WeakMap();
    function element(target) {
      const read = (key) => (values.get(target) ?? {})[key];
      const write = (key, value) => {
        values.set(target, { ...values.get(target), [key]: value });
        dom("set", target, key, value);
      };
      const ref = {
        get textContent() {
          return read("textContent") ?? "";
        },
        set textContent(value) {
          write("textContent", String(value));
        },
        get value() {
          return read("value") ?? "";
        },
        set value(value) {
          write("value", String(value));
        },
        get checked() {
          return read("checked") === true;
        },
        set checked(value) {
          write("checked", Boolean(value));
        },
        set className(value) {
          write("className", String(value));
        },
        set hidden(value) {
          write("hidden", Boolean(value));
        },
        append(...children) {
          for (const child of children)
            dom("append", target, references.get(child) ?? null, String(child));
        },
        appendChild(child) {
          this.append(child);
          return child;
        },
        remove() {
          dom("remove", target);
        },
        setAttribute(key, value) {
          dom("attr", target, String(key), String(value));
        },
        addEventListener(event, fn) {
          if (typeof fn !== "function") throw TypeError("Expected an event listener");
          const key = JSON.stringify([target, event]);
          if (!listeners.has(key)) {
            listeners.set(key, new Set());
            dom("listen", target, event, key);
          }
          listeners.get(key).add(fn);
        },
        removeEventListener(event, fn) {
          listeners.get(JSON.stringify([target, event]))?.delete(fn);
        },
      };
      references.set(ref, target);
      return ref;
    }
    const create = (tag) => {
      const target = ++nextElement;
      dom("create", target, tag);
      return element(target);
    };
    Object.defineProperty(globalThis, "document", {
      value: Object.freeze({
        getElementById: (id) => element("#" + id),
        querySelector: element,
        createElement: create,
        createElementNS: (_namespace, tag) => create(tag),
        get body() {
          return element("body");
        },
      }),
    });

    // Use the ordinary Response API for files in this snapshot without invoking browser fetch.
    const assetBase = "https://widget.invalid/";
    const assetRoot = new URL(initial.entry, assetBase);
    Object.defineProperty(globalThis, "fetch", {
      value: async (file) => {
        if (typeof file !== "string") throw TypeError("Expected a local path");
        const url = new URL(file, assetRoot);
        const path = url.pathname.slice(1);
        if (url.origin !== assetRoot.origin || !Object.hasOwn(initial.assets, path))
          throw Error("Asset is outside this web app");
        const bytes = Uint8Array.from(atob(initial.assets[path]), (char) => char.charCodeAt(0));
        return new Response(bytes);
      },
    });
    for (const name of ["Worker", "SharedWorker"])
      Object.defineProperty(globalThis, name, { value: undefined });

    addEventListener("message", ({ data }) => {
      switch (data.type) {
        case "reply": {
          const request = pending.get(data.id);
          if (!request) return;
          pending.delete(data.id);
          clearTimeout(request.timer);
          if (data.error) request.reject(Error(data.error));
          else request.resolve(data.value);
          break;
        }
        case "patch":
          snapshot = data.value;
          for (const fn of [...patches]) fn(snapshot);
          break;
        case "theme":
          theme = data.value;
          for (const fn of [...themes]) fn(theme);
          break;
        case "event":
          values.set(data.target, data.values);
          for (const fn of listeners.get(data.key) ?? []) {
            const currentTarget = element(data.target);
            fn({ ...data.event, currentTarget, target: currentTarget });
          }
          break;
      }
    });
  }

  function start(port, { bundle, patch, theme }) {
    const root = "https://widget.invalid/";
    const entry = new URL(bundle.entry, root);
    const load = (asset) => {
      if (typeof asset !== "string" || asset.length > 260) return;
      const url = new URL(asset, entry);
      const path = url.pathname.slice(1);
      if (url.origin === entry.origin && Object.hasOwn(bundle.assets, path)) return path;
    };
    const read = (path) =>
      new TextDecoder().decode(
        Uint8Array.from(atob(bundle.assets[path]), (char) => char.charCodeAt(0)),
      );
    const image = (asset, base = entry) => {
      const url = new URL(asset, base);
      const path = url.origin === entry.origin ? load("/" + url.pathname.slice(1)) : undefined;
      if (!path) return "";
      const extension = path.split(".").pop().toLowerCase();
      return Object.hasOwn(imageTypes, extension)
        ? "data:" + imageTypes[extension] + ";base64," + bundle.assets[path]
        : "";
    };
    const css = (body, base) =>
      body.replace(/url\(\s*["']?([^\s"')]+)["']?\s*\)/gi, (_, url) => {
        try {
          return 'url("' + image(url, base) + '")';
        } catch {
          return 'url("")';
        }
      });
    const style = (body, base) => {
      const sheet = document.createElement("style");
      sheet.textContent = css(body, base);
      document.head.append(sheet);
    };
    const create = (tag) =>
      htmlTags.has(tag)
        ? document.createElement(tag)
        : svgTags.has(tag)
          ? document.createElementNS("http://www.w3.org/2000/svg", tag)
          : null;
    const attr = (node, name, value) => {
      if (name === "src" && node.localName === "img") {
        const url = image(value);
        if (url) node.src = url;
      } else if (name === "type" && node.localName === "input" && inputTypes.has(value)) {
        node.type = value;
      } else if (attrs.has(name) || /^(?:aria|data)-[a-z0-9_-]+$/.test(name)) {
        node.setAttribute(
          name === "viewbox" ? "viewBox" : name,
          name === "style" ? css(value, entry) : value,
        );
      }
    };
    const scripts = [];
    const template = document.createElement("template");
    template.innerHTML = read(bundle.entry);
    function mount(parent, source) {
      if (source.nodeType === Node.TEXT_NODE) {
        parent.append(source.textContent);
        return;
      }
      const tag = source.localName;
      if (tag === "style") style(source.textContent, entry);
      if (tag === "link") {
        const path = load(source.getAttribute("href"));
        if (source.getAttribute("rel")?.toLowerCase() === "stylesheet" && path?.endsWith(".css"))
          style(read(path), new URL(path, root));
      }
      if (tag === "script") {
        const type = source.getAttribute("type");
        if (type && !["text/javascript", "application/javascript"].includes(type)) return;
        const path = load(source.getAttribute("src"));
        if (path && /\.m?js$/i.test(path)) scripts.push(read(path));
        else if (!source.hasAttribute("src")) scripts.push(source.textContent);
      }
      const node = create(tag);
      if (!node) return;
      for (const { name, value } of source.attributes) attr(node, name.toLowerCase(), value);
      if (tag === "button") node.type = "button";
      for (const child of source.childNodes) mount(node, child);
      parent.append(node);
    }
    // Parsing in a template keeps the original nodes inert. Mount only freshly created elements.
    for (const child of template.content.childNodes) mount(document.body, child);
    document.addEventListener("submit", (event) => event.preventDefault(), true);
    const values = (node) => ({
      textContent: node.textContent.slice(0, 64_000),
      value: typeof node.value === "string" ? node.value.slice(0, 64_000) : undefined,
      checked: node.checked,
    });
    const initialValues = Object.fromEntries(
      [...document.querySelectorAll("[id]")].map((node) => ["#" + node.id, values(node)]),
    );
    const prelude =
      "(" +
      guest.toString() +
      ")(" +
      JSON.stringify({
        entry: bundle.entry,
        assets: bundle.assets,
        values: initialValues,
        theme,
        patch,
      }) +
      ");\n";
    const url = URL.createObjectURL(
      new Blob([prelude, scripts.join("\n;\n")], { type: "text/javascript" }),
    );
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    const elements = new Map();
    const lookup = (target) =>
      Number.isSafeInteger(target)
        ? elements.get(target)
        : typeof target === "string" && target.length <= 260
          ? document.querySelector(target)
          : undefined;
    const subscriptions = new Set();
    let since = performance.now();
    let count = 0;

    worker.onmessage = ({ data }) => {
      if (performance.now() - since >= 1000) {
        since = performance.now();
        count = 0;
      }
      if (++count > 6000) {
        worker.terminate();
        return;
      }
      if (!data || !Array.isArray(data.args)) return;
      if (data.type === "rpc" && ["call", "sendChat"].includes(data.method)) {
        try {
          const message = JSON.stringify(data);
          if (message.length <= 140_000) port.postMessage(message);
          else worker.postMessage({ type: "reply", id: data.id, error: "Request is too large" });
        } catch {
          worker.postMessage({ type: "reply", id: data.id, error: "Expected a JSON request" });
        }
        return;
      }
      if (data.type !== "dom") return;
      const { op, target, args } = data;
      const [key, value] = args;
      try {
        if (op === "create" && Number.isSafeInteger(target) && elements.size < 3000) {
          const node = create(key);
          if (node) elements.set(target, node);
          return;
        }
        const node = lookup(target);
        if (!node) return;
        if (
          op === "attr" &&
          typeof key === "string" &&
          typeof value === "string" &&
          value.length <= 64_000
        )
          attr(node, key.toLowerCase(), value);
        if (op === "append") {
          const child = elements.get(key);
          if (child) node.append(child);
          else if (typeof value === "string" && value.length <= 64_000) node.append(value);
        }
        if (op === "remove" && Number.isSafeInteger(target)) {
          node.remove();
          elements.delete(target);
        }
        if (op === "set") {
          if (
            ["textContent", "className", "value"].includes(key) &&
            typeof value === "string" &&
            value.length <= 64_000
          )
            node[key] = value;
          if (["checked", "hidden"].includes(key) && typeof value === "boolean") node[key] = value;
        }
        if (
          op === "listen" &&
          events.has(key) &&
          typeof value === "string" &&
          value.length < 500 &&
          !subscriptions.has(value) &&
          subscriptions.size < 1000
        ) {
          subscriptions.add(value);
          node.addEventListener(key, (event) => {
            worker.postMessage({
              type: "event",
              key: value,
              target,
              values: values(node),
              event: { type: key, key: event.key },
            });
          });
        }
      } catch {
        // A selector or mutation can be invalid for this view.
      }
    };
    worker.onerror = () => {
      document.body.prepend(document.createTextNode("Web app script failed."));
      worker.terminate();
    };
    const applyTheme = ({ mode, tokens }) => {
      const style = document.documentElement.style;
      style.colorScheme = mode;
      for (const [key, value] of Object.entries(tokens)) style.setProperty("--yoke-" + key, value);
    };
    port.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "theme") applyTheme(message.value);
      worker.postMessage(message);
    };
    applyTheme(theme);
    addEventListener(
      "pagehide",
      () => {
        port.close();
        worker.terminate();
      },
      { once: true },
    );
  }

  function connect(event) {
    if (event.data !== "yoke-web-app" || event.ports.length !== 1) return;
    if (parent !== window && event.source !== parent) return;
    removeEventListener("message", connect);
    const port = event.ports[0];
    port.onmessage = ({ data }) => {
      try {
        start(port, JSON.parse(data));
      } catch {
        document.body.append("Unable to open this web app.");
        port.close();
      }
    };
    port.postMessage(JSON.stringify({ type: "ready" }));
  }
  addEventListener("message", connect);
})();
