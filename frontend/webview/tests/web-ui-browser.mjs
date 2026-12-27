import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { webAppFrameHeaders, webAppFramePath } from "agent-team-wire/protocol/web-app-frame";
import { headless } from "./headless-drivers.mjs";

const assets = fileURLToPath(new URL("../../../dist/webview/", import.meta.url));
const screenshots = resolve(process.env.YOKE_UI_SCREENSHOTS ?? ".agent-team/web-ui-review");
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
  { length: 13 },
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
    content: "检查左侧目录栏、内容舞台和这一轮的完整命令输出。",
  },
  {
    id: "reply",
    kind: "agent",
    agentId: "a",
    timestamp: time,
    status: "done",
    content:
      "已核对 Web 端的三个区域。文件列表按当前工作区加载，舞台方向会保留。\n\n| 检查项 | 状态 |\n| --- | --- |\n| 文件预览 | 已核对 |\n| Markdown | 已核对 |\n\n公式仍按 KaTeX 渲染，如 $E = mc^2$。\n\n```ts\nconst side = 'right';\n```",
    events: [
      { kind: "thinking", content: "先读取工作区状态，再核对临时对话的空态。", durationMs: 800 },
      {
        kind: "tool_use",
        toolName: "Grep",
        content: "**Grep** stage side",
        durationMs: 110,
        toolResult: "src/ui/layout.ts:12: stage side",
      },
      {
        kind: "tool_use",
        toolName: "Read",
        content: "**Read** `src/ui/layout.ts`",
        durationMs: 290,
        toolResult: "export const stage = 'right';",
      },
      {
        kind: "tool_use",
        toolName: "Edit",
        content: "**Edit** `src/ui/layout.ts`",
        durationMs: 300,
        toolInput: {
          tool: "Edit",
          file_path: "src/ui/layout.ts",
          old_string: "const stage = 'left';",
          new_string: "const stage = 'right';",
        },
        toolResult: "Applied",
      },
      {
        kind: "tool_use",
        toolName: "Bash",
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
    git: { branch: "feature/web-ui-v2", dirty: 2, ahead: 1, behind: 0 },
    view: { mode: "launcher", viewId: "operations" },
    projectLink: { projectId: "p", role: "lead" },
  }),
  workspace("worker", "Android device workspace", {
    hostId: "android",
    projectLink: { projectId: "p", role: "worker" },
    git: { branch: "android/long-workspace-branch", dirty: 0, ahead: 0, behind: 0 },
  }),
  workspace("offline", "Build workspace", {
    hostId: "build",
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
      goal: "验证目录、舞台与执行轨迹。",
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
  const paths = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const { pathname, searchParams } = url;
    const path = searchParams.get("path") ?? ".";
    function json(value, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    }
    if (pathname === "/api/file") {
      paths.push({ ws: searchParams.get("ws"), path });
      const entries =
        path === "."
          ? [
              { name: "src", dir: true, size: 0 },
              ...files.map((name) => ({ name, dir: false, size: longLine.length })),
            ]
          : path === "src"
            ? [{ name: "ui", dir: true, size: 0 }]
            : path === "src/ui"
              ? [{ name: "layout.ts", dir: false, size: 15 }]
              : undefined;
      return entries
        ? json({ kind: "dir", path, entries, truncated: false })
        : json({
            kind: "text",
            path: "/repo/" + path,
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
        top: "/repo",
        branch: "feature/web-ui-v2",
        base: "main",
        against: "HEAD",
        truncated: false,
        files: [{ path: "src/ui/layout.ts", status: "modified", added: 1, removed: 1 }],
      });
    if (pathname === "/api/diff/file")
      return json({
        path,
        diff: "@@ -1 +1 @@\n-const side = 'left';\n+const side = 'right';\n",
        binary: false,
        truncated: false,
      });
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
          presets: [],
          models: [{ id: "codex", label: "Codex", backend: "codex" }],
          commands: [],
        },
      });
      ws.on("message", (raw) => {
        const item = JSON.parse(raw);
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
  return { origin: "http://127.0.0.1:" + server.address().port, paths };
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
  assert.fail(`Browser condition was not met: ${fn} (${last})`);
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
      (![11, 12, 13, 14].includes(px) &&
        !(px === 16 && parent.closest(".yoke-prose")) &&
        !(px === 18 && parent.closest(".yoke-prose :is(h1,h2)"))) ||
      (/\p{Script=Han}/u.test(text) && px < 12) ||
      !["400", "500", "600", "700"].includes(style.fontWeight)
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
  await writeFile(resolve(screenshots, name + ".png"), await browser.screenshot());
}

for (const name of ["Edge", "Firefox"]) {
  test(name + " built Web UI", { timeout: 110_000 }, async (t) => {
    await mkdir(screenshots, { recursive: true });
    const { origin, paths } = await fixture(t);
    const browser = await headless(name, t);
    const label = name.toLowerCase();
    t.diagnostic("headless " + browser.version);
    const url = origin + "/#/workspace/lead";
    await browser.viewport(1512, 930);
    await browser.navigate(url);
    await until(browser, shown, ".chat-crumb-title", "界面重构");
    if (await evaluate(browser, () => document.documentElement.dataset.theme === "light"))
      await click(browser, '[aria-label="Theme"]');
    await until(browser, shown, ".trajectory-summary", "Worked for");
    await until(browser, shown, ".katex");
    assert.equal(
      await evaluate(
        browser,
        () => getComputedStyle(document.querySelector(".yoke-prose")).fontSize,
      ),
      "16px",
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
    await drag('[aria-label="Resize Explorer"]', 40);
    await until(browser, () => Number(localStorage.getItem("agent-team.explorer.width")) >= 298);
    await drag('[aria-label="Resize chat and stage"]', 78);
    await until(browser, () => Number(localStorage.getItem("agent-team.stage.chatRatio")) > 50);
    await click(browser, '[aria-label="Swap panes"]');
    await until(browser, () => document.querySelector(".shell-panes").dataset.side === "left");

    await click(browser, '[aria-label="Files"]');
    await click(browser, ".explorer-tree-row", "src");
    await until(browser, shown, ".explorer-tree-row", "src/ui");
    for (const file of files.slice(0, 9)) await click(browser, ".explorer-tree-row", file);
    assert.ok(paths.every(({ ws }) => ws === "lead"));
    const tabbar = ".stage-tab-track";
    await until(
      browser,
      () => document.querySelector(".stage-tab-edges").dataset.scrollStart === "true",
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
    await evaluate(browser, () =>
      document
        .querySelector('[role="tab"][aria-selected="true"]')
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    await click(browser, '[role="menuitem"]', "Pin");
    await evaluate(browser, () =>
      document
        .querySelector('[role="tab"][aria-selected="true"]')
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    await click(browser, '[role="menuitem"]', "Close to the Right");
    await until(browser, () => document.querySelectorAll('[role="tab"]').length === 1);
    await click(browser, '[aria-label="Close stage"]');
    await until(browser, shown, ".stage-tab-pin");
    await until(browser, () => !!document.querySelector(".code-overflow[data-scroll-end='true']"));
    assert.equal(
      await evaluate(browser, () => {
        const view = document.querySelector(".content-stage .code-view");
        if (!view || view.clientHeight < 120 || view.scrollHeight <= view.clientHeight + 100)
          return false;
        view.scrollTop = 240;
        return view.scrollTop >= 100;
      }),
      true,
      "Opened file preview must scroll vertically inside Content Stage",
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
    await click(browser, ".content-stage .code-gutter");
    await until(browser, shown, ".yoke-quote-ask", "Ask in chat");
    assert.ok((await evaluate(browser, quoteContrast)) >= 7, "Quote button readable in Dark mode");
    await click(browser, '[aria-label="Theme"]');
    await until(browser, () => document.documentElement.dataset.theme === "light");
    assert.ok((await evaluate(browser, quoteContrast)) >= 7, "Quote button readable in Light mode");
    await click(browser, '[aria-label="Clear line selection"]');
    await click(browser, '[aria-label="Projects"]');
    await checkText(browser);
    await shot(browser, label + "-light-desktop");

    await evaluate(browser, () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    await until(browser, shown, ".quick-open-item", "Swap panes");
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
    await click(browser, '[aria-label="Changes"]');
    await click(browser, '[aria-label="View as list"]');
    await click(browser, ".explorer-tree-row", "layout.ts");
    await click(browser, ".diff-mode button", "Split");
    await until(browser, shown, ".split-diff", "const side");
    await click(browser, '[aria-label="Open Operations in stage"]');
    await until(browser, shown, '.plugin-workspace-view iframe[sandbox="allow-scripts"]');
    const headers = await fetch(origin + webAppFramePath);
    assert.equal(headers.headers.get("connection-allowlist"), "()");
    await click(browser, '[aria-label="Devices"]');
    await click(browser, ".explorer-body button", "Open live screen");
    await click(browser, ".content-stage .live-viewport-heading button");
    await until(
      browser,
      shown,
      ".content-stage .live-viewport[data-open='true']",
      "Android screen",
    );
    await click(browser, '[aria-label="Chats"]');
    await click(browser, ".explorer-workspace-action", "临时讨论");
    assert.equal(
      await evaluate(
        browser,
        () =>
          !document.querySelector(".stage-tabbar") && !document.querySelector(".chat-stage-chip"),
      ),
      true,
    );
    await click(browser, '[aria-label="Files"]');
    await until(browser, shown, ".explorer-empty", "No workspace");
    await until(
      browser,
      () => document.querySelector('[aria-label="Files"]').dataset.unavailable === "true",
    );
    assert.equal(
      await evaluate(
        browser,
        () => getComputedStyle(document.querySelector(".yoke-composer")).maxWidth,
      ),
      "800px",
    );

    await browser.navigate("about:blank");
    await browser.navigate(url);
    await until(
      browser,
      () =>
        document.querySelector(".shell-panes")?.dataset.side === "left" &&
        document.documentElement.dataset.theme === "light",
    );
    await browser.viewport(414, 820);
    await until(browser, shown, '[aria-label="Open navigation"]');
    await evaluate(browser, () => document.querySelector('[aria-label="Open navigation"]').focus());
    await browser.press("Enter");
    await until(browser, shown, ".shell-navigation");
    await browser.press("Tab");
    assert.equal(
      await evaluate(browser, () =>
        document.querySelector(".shell-navigation").contains(document.activeElement),
      ),
      true,
      "Tab stays inside the navigation drawer",
    );
    await browser.press("Escape");
    await until(
      browser,
      () => document.activeElement?.getAttribute("aria-label") === "Open navigation",
    );
    if (browser.touch) await browser.touch();
    await click(browser, '[aria-label="Open navigation"]');
    await click(browser, '[aria-label="Open"]');
    if (!(await evaluate(browser, shown, ".open-close")))
      await click(browser, '[aria-label="Open navigation"]');
    if (browser.touch)
      assert.equal(
        await evaluate(
          browser,
          () => getComputedStyle(document.querySelector(".open-close")).opacity,
        ),
        "1",
      );
    await shot(browser, label + "-light-narrow");
    await click(browser, '[aria-label="Theme"]');
    await click(browser, '[aria-label="Close navigation"]');
    await checkText(browser);
    await shot(browser, label + "-dark-narrow");
    await click(browser, '[aria-label="Open navigation"]');
    await click(browser, '[aria-label="Files"]');
    await click(browser, ".explorer-tree-row", files[2]);
    await until(browser, shown, ".stage-tabbar", "Chat");
    await click(browser, ".stage-back", "Chat");
    await until(browser, shown, ".chat-pane textarea");
    assert.deepEqual(browser.errors(), []);
  });
}
