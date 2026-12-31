import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { webAppFrameHeaders, webAppFramePath } from "yoke-wire/protocol/web-app-frame";
import { headless } from "./headless-drivers.mjs";

const assets = fileURLToPath(new URL("../../../dist/webview/", import.meta.url));
const screenshots = resolve(process.env.YOKE_UI_SCREENSHOTS ?? ".yoke/web-ui-review");
const mime = {
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const time = Date.now();
const agent = {
  id: "a",
  name: "Architect",
  avatar: "glyph:diamond",
  color: "#888",
  model: "codex",
  isDefault: true,
};
const files = Array.from(
  { length: 38 },
  (_, i) => `feature-component-${String(i).padStart(2, "0")}.tsx`,
);
const longLine = "const item = " + JSON.stringify("文件内容 ".repeat(44)) + ";";
const stream = [
  {
    id: "request",
    kind: "user",
    agentId: null,
    timestamp: time,
    status: "done",
    content: "检查文件面板、标签分组和这一轮的完整命令输出。",
  },
  {
    id: "reply",
    model: "codex",
    context: { tokens: 3210, total: 64000 },
    kind: "agent",
    agentId: "a",
    timestamp: time,
    status: "done",
    content:
      "已核对 Studio 的三个区域。文件按设备分组显示，切换项目后可恢复分屏。\n\n| 检查项 | 状态 |\n| --- | --- |\n| 文件预览 | 已核对 |\n| Markdown | 已核对 |\n\n公式仍按 KaTeX 渲染，如 $E = mc^2$。\n\n```ts\nconst side = 'right';\n```",
    events: [
      { kind: "thinking", content: "先读取工作区状态，再核对临时对话的空态。", durationMs: 800 },
      {
        kind: "tool_use",
        toolName: "Grep",
        content: "**Grep** split side",
        durationMs: 110,
        toolResult: "src/ui/layout.ts:12: split side",
      },
      {
        kind: "tool_use",
        toolName: "Read",
        content: "**Read** `src/ui/layout.ts`",
        durationMs: 290,
        toolResult: "export const side = 'right';",
      },
      {
        kind: "tool_use",
        toolName: "Edit",
        content: "**Edit** `src/ui/layout.ts`",
        durationMs: 300,
        toolInput: {
          tool: "Edit",
          file_path: "src/ui/layout.ts",
          old_string: "const side = 'left';",
          new_string: "const side = 'right';",
        },
        toolResult: "Applied",
      },
      {
        kind: "tool_use",
        toolName: "Bash",
        toolUseId: "test",
        toolInput: { tool: "Bash", command: "npm test" },
        content: "**Bash** `npm test`",
        durationMs: 2400,
        toolResult:
          Array.from({ length: 16 }, (_, i) => `Test line ${i + 1}`).join("\n") + "\n(exit code 0)",
      },
      {
        kind: "tool_use",
        toolName: "mcp__panel__read_issue",
        content: "**mcp__panel__read_issue** ui/layout",
        durationMs: 300,
        toolResult: "Issue loaded.",
      },
    ],
  },
];
const host = { id: "local", label: "Windows", type: "local", connected: true, taskChat: true };
const workspace = (id, name, extra = {}) => ({
  id,
  name,
  hostId: "local",
  project: "Yoke",
  cwd: "/repo",
  agents: [agent],
  messages: [],
  messagesLoaded: true,
  createdAt: time,
  ...extra,
});
const workspaces = [
  workspace("lead", "界面重构 · Lead", {
    git: { branch: "feature/studio", dirty: 2, ahead: 1, behind: 0 },
    view: { mode: "launcher", viewId: "operations" },
    projectLink: { projectId: "p", role: "lead" },
  }),
  workspace("worker", "Android device workspace", {
    hostId: "android",
    cwd: "/mobile",
    projectLink: { projectId: "p", role: "worker" },
    git: { branch: "android/long-workspace-branch", dirty: 0, ahead: 0, behind: 0 },
  }),
  workspace("offline", "Build workspace", {
    hostId: "build",
    cwd: "/build",
    projectLink: { projectId: "p", role: "worker" },
  }),
  workspace("temporary", "临时讨论", { task: true, cwd: "", project: "" }),
  workspace("view", "独立插件视图", {
    view: { mode: "standalone", viewId: "operations" },
    agents: [],
    projectLink: { projectId: "p", role: "worker" },
  }),
];
const hash = "a".repeat(64);
const pluginUi = { kind: "web_app", viewId: "operations", actions: [] };
const bundle = {
  entry: "index.html",
  assets: {
    "index.html": Buffer.from("<h1>Local operations</h1><p>Live plugin view</p>").toString(
      "base64",
    ),
  },
};
const surface = {
  id: "android:screen",
  hostId: "android",
  kind: "android",
  title: "Android screen",
  width: 1080,
  height: 2400,
  available: true,
  controlMode: "idle",
  projection: "idle",
  geometryEpoch: 1,
};
const plugin = {
  id: "operations",
  version: "1",
  commands: [],
  probes: [],
  views: [{ id: "operations", title: "Operations", kind: "web_app" }],
  triggerStates: [{ id: "task", type: "cron", enabled: true, running: 0 }],
};
const project = {
  id: "p",
  name: "Yoke",
  root: "/repo",
  createdAt: time,
  leadWorkspaceId: "lead",
  objectives: [
    {
      id: "ui/web",
      area: "ui",
      title: "Web 界面重构",
      status: "active",
      priority: "high",
      goal: "验证目录、标签组与执行轨迹。",
      dependsOn: [],
      decisions: [],
      sessions: ["lead"],
      tasks: [{ id: "t1", text: "检查标签切换", state: "doing" }],
      updatedAt: time,
    },
  ],
};

async function fixture(t) {
  const socketServer = new WebSocketServer({ noServer: true });
  const projection = { jpeg: "", watches: 0, stops: 0 };
  const paths = [];
  const creations = [];
  const refreshed = new Set();
  let pending;
  function hold(endpoint) {
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    pending = { endpoint, started, gate };
    return {
      started: started.promise,
      release() {
        refreshed.add(endpoint);
        pending = undefined;
        gate.resolve();
      },
    };
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const { pathname, searchParams } = url;
    const path = searchParams.get("path") ?? ".";
    const ws = searchParams.get("ws");
    function json(value, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    }
    if (pending?.endpoint === pathname && ws === "lead") {
      pending.started.resolve();
      await pending.gate.promise;
    }
    if (pathname === "/api/file") {
      const root = workspaces.find((entry) => entry.id === ws)?.cwd;
      if (!root) return json({ error: "Unknown workspace" }, 404);
      const absolute = posix.resolve(root, path);
      const relative = posix.relative(root, absolute);
      paths.push({ ws, path: absolute });
      if (relative === ".." || relative.startsWith("../"))
        return json({ error: "Outside workspace" }, 404);
      const entries = !relative
        ? [
            { name: "src", dir: true, size: 0 },
            ...files.map((name) => ({ name, dir: false, size: longLine.length })),
            ...(refreshed.has(pathname) ? [{ name: "new.ts", dir: false, size: 18 }] : []),
          ]
        : relative === "src"
          ? [{ name: "ui", dir: true, size: 0 }]
          : relative === "src/ui"
            ? [{ name: "layout.ts", dir: false, size: 15 }]
            : undefined;
      return entries
        ? json({ kind: "dir", path: absolute, entries, truncated: false })
        : json({
            kind: "text",
            path: absolute,
            size: longLine.length,
            truncated: false,
            content:
              [
                longLine,
                ...Array.from(
                  { length: 119 },
                  (_, index) => `export const line${index + 2} = ${index + 2};`,
                ),
              ].join("\n") + "\n",
          });
    }
    if (pathname === "/api/diff")
      return json({
        top: workspaces.find((entry) => entry.id === ws)?.cwd,
        branch: "feature/studio",
        base: "main",
        against: "HEAD",
        truncated: false,
        files: [
          { path: "src/ui/layout.ts", status: "modified", added: 1, removed: 1 },
          ...files.map((path) => ({ path, status: "modified", added: 2, removed: 1 })),
          ...(refreshed.has(pathname)
            ? [{ path: "new.ts", status: "added", added: 3, removed: 0 }]
            : []),
        ],
      });
    if (pathname === "/api/diff/file")
      return json({
        path,
        diff: "@@ -1 +1 @@\n-const side = 'left';\n+const side = 'right';\n",
        binary: false,
        truncated: false,
      });
    if (pathname === "/test-language") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(
        '<link rel="icon" href="/yoke-icon.svg"><script>localStorage.setItem("yoke.language","en")</script><body>ready</body>',
      );
    }
    if (pathname === "/api/settings") return json({ groups: [], revision: "local" });
    if (pathname === "/api/peer") return json({ op: "unsupported" });
    const file = resolve(assets, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!file.startsWith(resolve(assets) + sep)) return res.writeHead(404).end();
    try {
      const content = await readFile(file);
      res
        .writeHead(200, {
          "Content-Type": mime[extname(file)] ?? "application/octet-stream",
          ...(pathname === webAppFramePath && webAppFrameHeaders),
        })
        .end(content);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on("upgrade", (req, socket, head) =>
    socketServer.handleUpgrade(req, socket, head, (ws) => {
      const send = (body) => ws.send(JSON.stringify(body));
      send({
        type: "init",
        projects: [project],
        workspaces,
        hosts: [
          host,
          { id: "android", label: "Android", type: "remote", connected: true, taskChat: true },
          { id: "build", label: "Build host", type: "remote", connected: false, taskChat: true },
        ],
        config: {
          capabilities: { projectPlugins: true },
          accounts: ["team"],
          presets: [],
          models: [{ id: "codex", label: "Codex", backend: "codex" }],
          commands: [],
        },
      });
      const resetsAt = Math.floor(time / 1000) + 5400;
      send({
        type: "system_status",
        cpuUsage: 23,
        memTotal: 8 * 1024 ** 3,
        memUsed: 2 * 1024 ** 3,
        quota: [
          {
            source: "codex",
            label: "Codex",
            fetchedAt: time,
            fiveHour: { utilization: 0.82, resetsAt },
            sevenDay: { utilization: 0.45, resetsAt },
          },
          {
            source: "agy",
            id: "gemini",
            label: "Gemini Models",
            fetchedAt: time,
            fiveHour: null,
            sevenDay: null,
            windows: [{ id: "gemini-day", period: "daily", utilization: 0.12 }],
          },
          {
            source: "agy",
            id: "partner",
            label: "Partner Models",
            fetchedAt: time,
            fiveHour: null,
            sevenDay: null,
            windows: [
              {
                id: "partner-day",
                name: "partner_preview_per_model_daily_remaining",
                period: "daily",
                utilization: 0,
              },
            ],
          },
        ],
      });
      ws.on("message", (raw) => {
        const item = JSON.parse(raw);
        if (item.type === "create_workspace") creations.push(item);
        if (item.type === "refresh_workspace_git" && item.workspaceId === "lead")
          send({ type: "workspace_updated", workspace: { ...workspaces[0], awaitsUser: true } });
        if (item.type === "load_messages")
          send({
            type: "workspace_messages",
            workspaceId: item.workspaceId,
            messages: item.workspaceId === "lead" ? stream : [],
            hasMore: false,
          });
        if (item.type === "plugin_state")
          send({
            type: "plugin_state",
            workspaceId: item.workspaceId,
            summary: { hash, plugin },
            approvals: [
              {
                kind: "plugin_approval",
                id: "a16fee69-4bab-4aca-8a56-848d8d766a76",
                hash,
                state: "pending",
                createdAt: time,
                reasons: ["Review configuration"],
                files: [],
              },
            ],
            view: { id: "web", hash, revision: 0, ui: pluginUi },
          });
        if (item.type === "plugin_web_app") send({ ...item, bundle });
        if (item.type === "surface_list")
          send({ type: "surface_list", requestId: item.requestId, surfaces: [surface] });
        if (item.type === "surface_watch" && item.surfaceId === surface.id) {
          const { id, hostId, width, height, geometryEpoch } = surface;
          send({
            type: "surface_state",
            hostId,
            geometryEpoch,
            surface: { ...surface, projection: "active" },
          });
          send({
            type: "surface_frame",
            hostId,
            geometryEpoch,
            meta: {
              surfaceId: id,
              seq: ++projection.watches,
              timestamp: Date.now(),
              tier: item.tier,
              width,
              height,
              mime: "image/jpeg",
              bytes: Buffer.byteLength(projection.jpeg, "base64"),
            },
            data: projection.jpeg,
          });
        }
        if (item.type === "surface_unwatch" && item.surfaceId === surface.id) projection.stops++;
        if (item.type === "ping") send({ type: "pong", id: item.id });
      });
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const ws of socketServer.clients) ws.terminate();
    socketServer.close();
    server.close();
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    paths,
    hold,
    projection,
    creations,
  };
}

function evaluate(browser, fn, ...args) {
  return browser.value(`(${fn})(...${JSON.stringify(args)})`);
}

async function until(browser, fn, ...args) {
  let last;
  for (let retry = 0; retry < 70; retry++) {
    try {
      last = await evaluate(browser, fn, ...args);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await delay(100);
  }
  assert.fail(`Browser condition was not met: ${fn} ${JSON.stringify(args)} (${last})`);
}

function shown(selector, text) {
  return [...document.querySelectorAll(selector)].some(
    (node) => node.checkVisibility() && (!text || node.textContent.includes(text)),
  );
}

async function click(browser, selector, text) {
  try {
    await until(browser, shown, selector, text);
  } catch (error) {
    const page = await evaluate(browser, () =>
      JSON.stringify({
        width: innerWidth,
        route: location.hash,
        text: document.body.innerText.slice(0, 1000),
      }),
    );
    throw new Error(
      `Could not click ${selector}${text ? ` (${text})` : ""}\n${page}\n${browser.errors().join("\n")}`,
      { cause: error },
    );
  }
  await evaluate(
    browser,
    (selector, text) => {
      const el = [...document.querySelectorAll(selector)].find(
        (node) => node.checkVisibility() && (!text || node.textContent.includes(text)),
      );
      el.click();
    },
    selector,
    text,
  );
}

function typography() {
  const errors = [];
  let count = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    const parent = node.parentElement;
    if (
      !text ||
      !parent?.checkVisibility({ checkOpacity: true }) ||
      parent.closest("script,style,svg,.katex")
    )
      continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (
      ![...range.getClientRects()].some(
        ({ width, height, bottom, right, top, left }) =>
          width && height && bottom > 0 && right > 0 && top < innerHeight && left < innerWidth,
      )
    )
      continue;
    count++;
    const style = getComputedStyle(parent);
    const px = parseFloat(style.fontSize);
    if (
      (![11, 11.5, 12, 12.5, 13, 14].includes(px) &&
        !(px === 18 && parent.closest(".yoke-prose :is(h1,h2)"))) ||
      (/\p{Script=Han}/u.test(text) && px < 11) ||
      (!["400", "500", "600", "700"].includes(style.fontWeight) &&
        !(style.fontWeight === "510" && parent.closest('.canvas-tab[data-active="true"]')))
    )
      errors.push([text, style.fontSize, style.fontWeight]);
    for (let el = parent; el && el !== document.body; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (css.maskImage !== "none" || css.filter !== "none")
        errors.push([text, el.className, css.maskImage, css.filter]);
    }
  }
  return JSON.stringify({ count, errors });
}

async function checkText(browser) {
  const { count, errors } = JSON.parse(await evaluate(browser, typography));
  assert.ok(count >= 15);
  assert.deepEqual(errors, []);
}

async function shot(browser, name) {
  await evaluate(browser, () => document.fonts.ready.then(() => true));
  assert.equal(
    await evaluate(browser, () => {
      const page = document.scrollingElement;
      return page.scrollWidth <= innerWidth && page.scrollHeight <= innerHeight;
    }),
    true,
    "Only pane contents should scroll, not the entire page",
  );
  await writeFile(resolve(screenshots, name + ".png"), await browser.screenshot());
}

const tree = '.device-group[aria-label="Windows"] .resource-tree';
const selectedFile = '.canvas-group[data-panel="file"]';

async function refresh(browser, hold, changes) {
  await until(browser, shown, `${tree} [aria-current="location"]`);
  const gate = hold(changes ? "/api/diff" : "/api/file");
  try {
    await evaluate(
      browser,
      (selector) => {
        const listing = document.querySelector(selector);
        const scroll = listing.closest(".dock-scroll");
        const rows = [
          listing.querySelector('[aria-current="location"]'),
          listing.querySelector('[aria-expanded="true"]'),
          document.querySelector(".session-row[aria-current]"),
          document.querySelector('.canvas-group[data-focused="true"] [aria-selected="true"]'),
        ];
        if (rows.some((row) => !row)) throw Error("Refresh requires selected and expanded rows");
        scroll.scrollTop = 36;
        if (!scroll.scrollTop) throw Error("Fixture should overflow its panel");
        const initial = scroll.scrollTop;
        let replaced = false;
        const observer = new MutationObserver((changes) => {
          for (const change of changes) {
            for (const node of change.removedNodes)
              if (rows.some((row) => node.contains(row))) replaced = true;
            for (const node of change.addedNodes)
              if (
                node instanceof Element &&
                (node.matches('.tree-note[role="status"]') ||
                  node.querySelector('.tree-note[role="status"]'))
              )
                replaced = true;
          }
        });
        observer.observe(document.querySelector(".studio-body"), {
          childList: true,
          subtree: true,
        });
        window.refreshStable = (done) => {
          if (done) {
            observer.disconnect();
            delete window.refreshStable;
          }
          return (
            !replaced &&
            rows.every((row) => row.isConnected) &&
            scroll.scrollTop === initial &&
            rows[0].getAttribute("aria-current") === "location" &&
            rows[1].getAttribute("aria-expanded") === "true" &&
            rows[2].hasAttribute("aria-current") &&
            rows[3].getAttribute("aria-selected") === "true"
          );
        };
        return true;
      },
      tree,
    );
    await click(
      browser,
      changes ? '[aria-label="Refresh Git Changes"]' : '[aria-label="Refresh Files"]',
    );
    await Promise.race([
      gate.started,
      delay(6000, undefined, { ref: false }).then(() => assert.fail("Refresh sent no request")),
    ]);
    await until(browser, shown, ".session-row[aria-current] .live-dot");
    assert.equal(
      await evaluate(browser, () => window.refreshStable(false)),
      true,
      "Cached entries stay mounted while a response is pending",
    );
  } finally {
    gate.release();
  }
  await until(browser, shown, `${tree} .tree-row`, "new.ts");
  assert.equal(
    await evaluate(browser, () => window.refreshStable(true)),
    true,
    "Applying a delta preserves the same folder, file, session and tab nodes",
  );
}

async function usage(browser, label) {
  await click(browser, panelTab("usage"));
  await until(browser, shown, '.usage-panel [role="meter"][aria-label="Codex · 5h"]', "82%");
  await until(
    browser,
    shown,
    '.usage-panel [role="meter"][aria-label="Antigravity · Partner Models · partner_preview_per_model_daily_remaining"]',
    "0%",
  );
  assert.ok(
    await evaluate(browser, () => {
      const pane = document.querySelector(".usage-panel");
      const bounds = pane.getBoundingClientRect();
      const tracks = [...pane.querySelectorAll(".usage-track")];
      return (
        pane.scrollWidth <= pane.clientWidth + 1 &&
        tracks.length === 4 &&
        tracks.every((track) => track.clientWidth > 5) &&
        bounds.top >= 0 &&
        bounds.bottom <= innerHeight + 1
      );
    }),
    "Model usage must fit the current panel",
  );
  await shot(browser, label + "-usage");
  await click(browser, panelTab("sessions"));
}

async function layoutAction(browser, action) {
  await click(browser, '[aria-label="Layout and panels"]');
  await click(browser, '[role="menuitem"]', action);
}

async function groupAction(browser, panel, action) {
  await click(browser, '.canvas-group[data-panel="' + panel + '"] [aria-label="Group actions"]');
  await click(browser, '[role="menuitem"]', action);
}

function panelTab(panel) {
  return '.canvas-tab[data-panel="' + panel + '"] [role="tab"]';
}

async function follow(browser) {
  await layoutAction(browser, "Follow Architect · 界面重构 · Lead");
  await until(browser, shown, ".trace-scroll", "Test line 16");
  await until(browser, shown, ".follow-actions small", "Architect");
  await click(browser, '[aria-label="Pause following"]');
  await click(browser, '[aria-label="Resume following"]');
  await click(browser, '.follow-actions [aria-label="Stop following"]');
  await until(
    browser,
    () =>
      document.querySelectorAll(".canvas-group").length === 4 &&
      !!document.querySelector('.canvas-content[data-kind="chat"]') &&
      !document.querySelector(".trace-scroll") &&
      !document.querySelector(".follow-actions"),
  );
}

for (const name of ["Edge", "Firefox"]) {
  test(name + " built Web UI", { timeout: 110_000 }, async (t) => {
    await mkdir(screenshots, { recursive: true });
    const { origin, paths, hold, projection, creations } = await fixture(t);
    const browser = await headless(name, t);
    const label = name.toLowerCase();
    t.diagnostic("headless " + browser.version);
    const url = origin + "/#/workspace/lead";
    await browser.viewport(1512, 930);
    // The browser's system locale can be Chinese even under a clean test profile.
    await browser.navigate(origin + "/test-language");
    await until(browser, () => document.body?.textContent === "ready");
    await browser.navigate(url);
    await until(browser, shown, '.canvas-tab [role="tab"]', "界面重构");
    if (await evaluate(browser, () => document.documentElement.dataset.theme === "light"))
      await layoutAction(browser, "Dark theme");
    await until(browser, shown, ".session-row[aria-current]", "界面重构");
    await until(browser, shown, '.project-row[data-current="true"]', "Yoke");
    await until(browser, shown, panelTab("changes"));
    await until(browser, shown, tree);
    const groupActionsButton = (panel) =>
      `.canvas-group[data-panel="${panel}"] [aria-label="Group actions"]`;
    await click(browser, groupActionsButton("projects"));
    await click(browser, '[role="menuitem"]', "New temporary chat");
    await until(browser, shown, '[role="dialog"][aria-label="New chat"]');
    await click(browser, '[role="dialog"] button', "Cancel");
    await click(browser, groupActionsButton("sessions"));
    await until(browser, shown, '[role="menuitem"]', "My messages");
    assert.equal(
      await evaluate(browser, () =>
        [...document.querySelectorAll('[role="menuitem"]')].some((item) =>
          /New (project|chat|temporary chat)/.test(item.textContent),
        ),
      ),
      false,
    );
    await click(browser, groupActionsButton("sessions"));
    await click(browser, '.canvas-group[data-panel="sessions"] [aria-label="New worker in Yoke"]');
    const workerDialog = '[role="dialog"][aria-label="New worker in Yoke"]';
    await until(browser, shown, workerDialog);
    await evaluate(
      browser,
      (selector) => {
        const form = document.querySelector(selector);
        const device = form.querySelector("select");
        device.value = "android";
        device.dispatchEvent(new Event("change", { bubbles: true }));
      },
      workerDialog,
    );
    await click(browser, `${workerDialog} button[type="submit"]`, "Create");
    await until(
      browser,
      () => !document.querySelector('[role="dialog"][aria-label="New worker in Yoke"]'),
    );
    assert.deepEqual(
      { hostId: creations[0]?.hostId, projectId: creations[0]?.projectId },
      { hostId: "android", projectId: "p" },
    );
    await shot(browser, label + "-workspace");
    await click(browser, '[aria-label="Settings"]');
    await click(browser, ".settings-tabs button", "Appearance");
    await until(browser, shown, ".appearance-settings");
    assert.equal(
      await evaluate(
        browser,
        () => document.querySelectorAll('.font-row input[type="range"]').length,
      ),
      5,
    );
    await shot(browser, label + "-appearance");
    await click(browser, ".settings-dialog .dialog-actions button", "Close");
    await until(browser, () => !document.querySelector(".settings-dialog"));
    await usage(browser, label);
    await until(browser, shown, ".trajectory-summary", "Worked for");
    await until(browser, shown, ".katex");
    await follow(browser);
    await until(browser, shown, ".katex");
    assert.equal(
      await evaluate(
        browser,
        () => getComputedStyle(document.querySelector(".yoke-prose")).fontSize,
      ),
      "13px",
    );
    await click(browser, ".trajectory-summary");
    await click(browser, ".trajectory-toggle", "Thought");
    await click(browser, ".trajectory-toggle", "Ran");
    await until(browser, shown, ".trajectory-drawer", "Showing 10 of");
    assert.equal(
      await evaluate(browser, () => {
        const scroll = document.querySelector(".yoke-stream-scroll");
        if (!scroll || scroll.scrollWidth > scroll.clientWidth + 1) return false;
        const limit = scroll.getBoundingClientRect().right + 1;
        return [
          ...document.querySelectorAll(".trajectory, .trajectory-step, .trajectory-drawer"),
        ].every((node) => node.getBoundingClientRect().right <= limit);
      }),
      true,
      "Expanded thought and toolcall steps must not overflow the chat stream horizontally",
    );
    await click(browser, ".trajectory-drawer button", "View all");
    await until(browser, shown, ".trace-scroll", "Test line 16");
    await checkText(browser);
    await shot(browser, label + "-dark-desktop");

    async function drag(selector, delta) {
      const rect = JSON.parse(
        await evaluate(
          browser,
          (selector) =>
            JSON.stringify(document.querySelector(selector).getBoundingClientRect().toJSON()),
          selector,
        ),
      );
      await browser.drag(
        Math.floor(rect.x + rect.width / 2),
        Math.floor(rect.y + 90),
        Math.floor(rect.x + delta),
      );
    }
    const divider = '.canvas-divider[aria-orientation="vertical"]';
    await drag(divider, 40);
    await until(
      browser,
      () => document.querySelector('.canvas-group[data-panel="files"]').clientWidth >= 254,
    );
    await click(browser, panelTab("changes"));
    await groupAction(browser, "changes", "Split right");
    await until(browser, () => {
      const files = document.querySelector('.canvas-group[data-panel="files"]');
      const git = document.querySelector('.canvas-group[data-panel="changes"]');
      const usage = document.querySelector('.canvas-tab[data-panel="usage"]');
      return (
        files &&
        git &&
        files.getBoundingClientRect().right < git.getBoundingClientRect().left &&
        usage &&
        !files.contains(usage)
      );
    });
    await groupAction(browser, "changes", "Merge with adjacent group");
    await until(
      browser,
      shown,
      '.canvas-group[data-panel="changes"] .canvas-tab[data-panel="files"]',
    );
    await groupAction(browser, "changes", "Split down");
    await until(browser, () => {
      const files = document.querySelector('.canvas-group[data-panel="files"]');
      const git = document.querySelector('.canvas-group[data-panel="changes"]');
      return files && git && files.getBoundingClientRect().bottom < git.getBoundingClientRect().top;
    });
    await groupAction(browser, "changes", "Merge with adjacent group");
    await click(browser, panelTab("files"));
    await click(browser, '.canvas-group[data-panel="sessions"] .panel-close');
    await until(browser, () => !document.querySelector(".session-row"));
    await click(browser, '[aria-label="Quick open"]');
    await click(browser, ".quick-open-item", "Sessions");
    await until(browser, shown, ".session-row", "Android device workspace");
    assert.ok(
      await evaluate(
        browser,
        () =>
          document.querySelector('.canvas-group[data-panel="sessions"]').getBoundingClientRect()
            .left >
          innerWidth / 2,
      ),
    );
    await groupAction(browser, "trace", "Merge with adjacent group");
    await until(browser, () => document.querySelectorAll(".canvas-group").length === 4);
    await groupAction(browser, "trace", "Split right");
    await until(browser, shown, '.canvas-content[data-kind="chat"]');
    const [from, y, to] = JSON.parse(
      await evaluate(browser, () => {
        const source = document
          .querySelector('.canvas-group:has([data-kind="trace"]) [role="tab"]')
          .getBoundingClientRect();
        const target = document
          .querySelector('.canvas-group:has([data-kind="chat"]) .canvas-strip')
          .getBoundingClientRect();
        return JSON.stringify(
          [
            source.left + source.width / 2,
            source.top + source.height / 2,
            target.left + target.width / 2,
          ].map(Math.round),
        );
      }),
    );
    await browser.drag(from, y, to);
    await until(
      browser,
      () =>
        document.querySelectorAll(".canvas-group").length === 4 &&
        !!document.querySelector(
          '.canvas-group:has(.canvas-tab[data-kind="chat"]):has(.canvas-tab[data-kind="trace"])',
        ),
    );
    await groupAction(browser, "trace", "Split right");
    await until(browser, shown, '.canvas-content[data-kind="trace"]');

    const before = await evaluate(
      browser,
      (selector) => Number(document.querySelector(selector).getAttribute("aria-valuenow")),
      divider,
    );
    await drag(divider, 78);
    await until(
      browser,
      (selector, initial) =>
        Number(document.querySelector(selector).getAttribute("aria-valuenow")) > initial + 68,
      divider,
      before,
    );
    const width = await evaluate(
      browser,
      (selector) => document.querySelector(selector).getAttribute("aria-valuenow"),
      divider,
    );
    const maximize = () =>
      evaluate(browser, () =>
        document
          .querySelector('.canvas-group[data-focused="true"] .canvas-bar')
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
      );
    await maximize();
    await until(browser, shown, '[aria-label="Restore groups"]');
    await maximize();
    await until(browser, shown, divider);

    await click(browser, `${tree} .tree-row`, "src");
    await until(browser, shown, `${tree} .tree-row`, "src / ui");
    await click(browser, `${tree} .tree-row`, "layout.ts");
    await refresh(browser, hold, false);
    for (const file of files.slice(0, 9)) await click(browser, `${tree} .tree-row`, file);
    await until(browser, shown, `${selectedFile} [aria-selected="true"]`, files[8]);
    assert.ok(paths.some(({ ws, path }) => ws === "worker" && path === "/mobile"));
    assert.ok(paths.some(({ ws, path }) => ws === "lead" && path === "/repo/src/ui/layout.ts"));
    assert.ok(
      paths.every(({ ws, path }) =>
        ws === "lead" ? path.startsWith("/repo") : ws === "worker" && path === "/mobile",
      ),
    );
    const tabbar = `${selectedFile} .canvas-tabs`;
    await until(
      browser,
      () =>
        document.querySelector('.canvas-group:has([data-kind="file"]) .canvas-strip').dataset
          .scrollStart === "true",
    );
    await evaluate(
      browser,
      (selector) => {
        document.querySelector(selector).scrollLeft = 0;
      },
      tabbar,
    );
    assert.equal(
      await evaluate(
        browser,
        (selector) => {
          const track = document.querySelector(selector);
          track.dispatchEvent(
            new WheelEvent("wheel", { deltaY: 215, bubbles: true, cancelable: true }),
          );
          const horizontal = new WheelEvent("wheel", {
            deltaX: 10,
            deltaY: 2,
            bubbles: true,
            cancelable: true,
          });
          track.dispatchEvent(horizontal);
          return track.scrollLeft >= 210 && !horizontal.defaultPrevented;
        },
        tabbar,
      ),
      true,
    );
    const context = () =>
      evaluate(browser, () =>
        document
          .querySelector('.canvas-group:has([data-kind="file"]) [role="tab"][aria-selected="true"]')
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      );
    await context();
    await click(browser, '[role="menuitem"]', "Pin");
    await context();
    await click(browser, '[role="menuitem"]', "Close to the Right");
    await until(
      browser,
      (selector) => document.querySelectorAll(selector).length === 1,
      `${tabbar} [role="tab"]`,
    );
    await click(browser, `${tree} .tree-row`, files[0]);
    await context();
    await click(browser, '[role="menuitem"]', "Close All");
    await until(browser, shown, `${tabbar} [data-pinned="true"]`);
    await until(browser, () => !!document.querySelector(".code-overflow[data-scroll-end='true']"));
    assert.equal(
      await evaluate(browser, () => {
        const view = document.querySelector(".canvas-content .code-view");
        if (!view || view.clientHeight < 120 || view.scrollHeight <= view.clientHeight + 100)
          return false;
        view.scrollTop = 240;
        return view.scrollTop >= 100;
      }),
      true,
      "An open file preview must scroll vertically inside its group",
    );
    const quoteContrast = () => {
      const btn = document.querySelector(".yoke-quote-ask");
      if (!btn) return 0;
      const values = (color) =>
        color
          .match(/[\d.]+/g)
          .map(Number)
          .slice(0, 3);
      const luminance = (color) =>
        values(color).reduce((sum, channel, i) => {
          const v = channel / 255;
          return (
            sum +
            [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          );
        }, 0);
      const [a, b] = [
        luminance(getComputedStyle(btn).color),
        luminance(getComputedStyle(btn).backgroundColor),
      ].sort((a, b) => b - a);
      return (a + 0.05) / (b + 0.05);
    };
    const readableSelection = () => {
      const layer = document.querySelector(
        '.yoke-source[data-picked="true"] :is(.code-view-inner, .diff-inner)',
      );
      if (!layer) return false;
      const overlay = getComputedStyle(layer, "::after");
      const opacity = Number(overlay.opacity);
      return parseFloat(overlay.height) > 0 && opacity > 0 && opacity <= 0.25;
    };
    await click(browser, ".canvas-content .code-gutter");
    await until(browser, shown, ".yoke-quote-ask", "Ask in chat");
    assert.ok(await evaluate(browser, readableSelection), "Dark highlight leaves text readable");
    assert.ok((await evaluate(browser, quoteContrast)) >= 7, "Quote button readable in Dark mode");
    await layoutAction(browser, "Light theme");
    await until(browser, () => document.documentElement.dataset.theme === "light");
    assert.ok((await evaluate(browser, quoteContrast)) >= 7, "Quote button readable in Light mode");
    assert.ok(await evaluate(browser, readableSelection), "Light highlight leaves text readable");
    await click(browser, '[aria-label="Clear line selection"]');

    await until(browser, shown, ".index-link", "Yoke");
    await evaluate(browser, () =>
      document.querySelector('.project-row[data-current="true"] .index-link').focus(),
    );
    await click(browser, '[aria-label="Pin Yoke"]');
    await until(browser, shown, ".project-list h3", "Pinned");
    await checkText(browser);
    await shot(browser, label + "-light-desktop");

    await evaluate(browser, () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    await until(browser, shown, ".quick-open-item", "Browse projects");
    assert.equal(
      await evaluate(browser, () => {
        const hint = document.querySelector(".quick-open-hint");
        const values = (color) =>
          color
            .match(/[\d.]+/g)
            .map(Number)
            .slice(0, 3);
        const luminance = (color) =>
          values(color).reduce((sum, channel, i) => {
            const v = channel / 255;
            return (
              sum +
              [0.2126, 0.7152, 0.0722][i] *
                (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        const [a, b] = [
          luminance(getComputedStyle(hint).color),
          luminance(getComputedStyle(document.querySelector(".quick-open")).backgroundColor),
        ].sort((a, b) => b - a);
        return (a + 0.05) / (b + 0.05) >= 4.5;
      }),
      true,
    );
    await browser.press("Escape");
    await until(browser, () => !document.querySelector(".quick-open"));
    await click(browser, panelTab("changes"));
    await click(browser, `${tree} .tree-row`, "layout.ts");
    await refresh(browser, hold, true);
    await groupAction(browser, "changes", "View as list");
    await until(browser, shown, `${tree}[aria-label="Changes list"]`);
    await click(browser, `${tree} .tree-row`, "layout.ts");
    await click(browser, ".canvas-content .diff-add .diff-gutter");
    await until(browser, shown, ".yoke-quote-ask", "Ask in chat");
    assert.ok(await evaluate(browser, readableSelection), "Diff highlight leaves text readable");
    await click(browser, '[aria-label="Clear line selection"]');
    await click(browser, ".diff-mode button", "Split");
    await until(browser, shown, ".split-diff", "const side");
    await click(browser, '[aria-label="Open Operations"]');
    await until(browser, shown, '.plugin-workspace-view iframe[sandbox="allow-scripts"]');
    const headers = await fetch(origin + webAppFramePath);
    assert.equal(headers.headers.get("connection-allowlist"), "()");
    await click(browser, panelTab("devices"));
    await click(browser, ".device-list .yoke-device-row", "Android");
    await until(browser, shown, '.device-list [aria-pressed="true"]', "Online");
    await until(browser, shown, '.yoke-device-section[aria-label="Android"]');
    await until(browser, shown, '.yoke-device-section[aria-label="Build host"]', "Offline");
    await shot(browser, label + "-devices");
    projection.jpeg = await evaluate(
      browser,
      ({ width, height }) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        context.fillStyle = "#0d1117";
        context.fillRect(0, 0, width, height);
        context.fillStyle = "#8b949e";
        context.font = "48px monospace";
        context.textAlign = "center";
        context.fillText(width + " × " + height, width / 2, height / 2);
        return canvas.toDataURL("image/jpeg").split(",")[1];
      },
      surface,
    );
    const watchCount = projection.watches;
    await click(browser, '.yoke-device-section [aria-label="Android screen · Live Screen"]');
    await until(browser, shown, '.canvas-content[data-kind="screen"] .live-viewport-canvas img');
    assert.ok(projection.watches > watchCount, "opening a device screen starts the stream");
    await click(browser, '[aria-label="Close tab Android screen · Live Screen"]');
    await click(browser, panelTab("projects"));
    await click(browser, panelTab("files"));
    await click(browser, ".resource-link", "Android screen");
    await until(browser, shown, '.canvas-content .live-viewport-toggle[aria-expanded="true"]');
    const moreTools = ".live-display-tools > button[aria-expanded]:not(.live-scale)";
    await click(browser, moreTools);
    await until(browser, shown, ".live-display-details strong", "Android screen");
    await click(browser, moreTools);
    await until(
      browser,
      ({ width, height }) => {
        const image = document.querySelector(".live-viewport-canvas img");
        return (
          image?.checkVisibility() && image.naturalWidth === width && image.naturalHeight === height
        );
      },
      surface,
    );
    await click(browser, ".live-display-tools .live-scale");
    await click(browser, ".live-scale-list button", "100%");
    await until(
      browser,
      ({ width, height }) => {
        const rect = document.querySelector(".live-viewport-canvas img")?.getBoundingClientRect();
        return rect && Math.abs(rect.width - width) < 1 && Math.abs(rect.height - height) < 1;
      },
      surface,
    );
    await shot(browser, label + "-device");
    const stops = projection.stops;
    await click(browser, '.canvas-content .live-viewport-toggle[aria-expanded="true"]');
    await until(browser, () => !document.querySelector(".live-viewport-canvas img"));
    for (let i = 0; i < 50 && projection.stops === stops; i++) await delay(50);
    assert.ok(projection.stops > stops, "closing preview cancels the stream");
    await click(browser, ".index-link", "Temporary chats");
    await until(browser, shown, ".session-row[aria-current]", "临时讨论");
    await click(browser, '.canvas-group[data-panel="sessions"] [aria-label="New temporary chat"]');
    await click(browser, '[role="dialog"] button', "Cancel");
    assert.equal(
      await evaluate(
        browser,
        () =>
          document.querySelectorAll('.canvas-tab:not([data-kind="panel"])').length === 1 &&
          !!document.querySelector('.canvas-content[data-kind="chat"]'),
      ),
      true,
    );
    await until(browser, shown, ".panel-note", "This chat has no working directory");
    await until(
      browser,
      () =>
        !document.querySelector('[aria-label="Files tree"]') &&
        !!document.querySelector(".conversation textarea"),
    );
    assert.equal(
      await evaluate(
        browser,
        () => getComputedStyle(document.querySelector(".yoke-composer")).maxWidth,
      ),
      "696px",
    );

    await browser.navigate("about:blank");
    await browser.navigate(url);
    await until(
      browser,
      (selector, expected) =>
        document.querySelector(selector)?.getAttribute("aria-valuenow") === expected &&
        !!document.querySelector('.canvas-group[data-panel="chat"]') &&
        document.querySelector('.canvas-tab [data-pinned="true"]') &&
        document.documentElement.dataset.theme === "light",
      divider,
      width,
    );
    await browser.viewport(414, 820);
    await until(
      browser,
      () =>
        document.querySelectorAll(".canvas-group").length === 1 &&
        !!document.querySelector('.studio-canvas[data-compact="true"]'),
    );
    await evaluate(browser, () => document.querySelector('[aria-label="All tabs"]').focus());
    await browser.press("Enter");
    await until(browser, shown, '[role="menuitem"]', "Projects");
    await evaluate(browser, () =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      ),
    );
    assert.ok(
      await evaluate(browser, () => document.activeElement.matches('[role="menuitem"]')),
      "Keyboard navigation stays inside the compact tabs menu",
    );
    await browser.press("Escape");
    await until(browser, () => document.activeElement?.getAttribute("aria-label") === "All tabs");
    if (browser.touch) await browser.touch();
    await click(browser, panelTab("projects"));
    await until(browser, shown, ".project-list h3", "Pinned");
    if (browser.touch)
      assert.equal(
        await evaluate(browser, () =>
          document
            .querySelector('.project-row[data-current="true"] .icon-button')
            .checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        ),
        true,
        "Project pin controls should remain visible on touchscreens",
      );

    await usage(browser, label + "-narrow");
    await shot(browser, label + "-light-narrow");
    await layoutAction(browser, "Dark theme");
    await click(browser, '.canvas-tab [role="tab"]', "界面重构");
    await until(browser, shown, ".conversation textarea");
    await checkText(browser);
    await shot(browser, label + "-dark-narrow");
    await click(browser, panelTab("files"));
    await click(browser, `${tree} .tree-row`, files[2]);
    await until(browser, shown, ".canvas-content .code-view");
    await until(browser, shown, '.canvas-tab [aria-selected="true"]', files[2]);
    assert.equal(
      await evaluate(browser, () => {
        const close = document.querySelector('.canvas-tab[data-active="true"] .canvas-tool');
        return (
          close.checkVisibility({ checkOpacity: true }) && getComputedStyle(close).opacity === "1"
        );
      }),
      true,
      "Active tab close controls should remain available on mobile",
    );
    await click(browser, '.canvas-tab [role="tab"]', "界面重构");
    await until(browser, shown, ".conversation textarea");
    await browser.viewport(1512, 930);
    await until(
      browser,
      (selector, expected) =>
        document.querySelectorAll(".canvas-group").length === 5 &&
        document.querySelector(selector)?.getAttribute("aria-valuenow") === expected &&
        !!document.querySelector('.canvas-group[data-panel="sessions"]') &&
        !!document.querySelector('.canvas-group[data-panel="files"]'),
      divider,
      width,
    );
    assert.deepEqual(browser.errors(), []);
  });
}
