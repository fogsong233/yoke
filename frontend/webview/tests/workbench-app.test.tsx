import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { appearanceReady, startAppearance, updateAppearance } from "../src/appearance";
import * as peer from "../src/panels/peer-transfer";
import type { HostInfo, ModelOption, Project, Workspace } from "../src/state/useServer";
import { PHONE } from "../src/viewport/viewport";
import { FakeSocket } from "./fakeSocket";

const appearanceKey = "agent-team.appearance";
const tabsKey = "agent-team.workbench.tabs";
const share = { id: "docs", label: "Docs", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
const hosts: HostInfo[] = [
  { id: "local", label: "Local", type: "local", connected: true, taskChat: true, shares: [share] },
  { id: "mac", label: "Mac", type: "remote", connected: true, taskChat: true, shares: [share] },
];
const models: ModelOption[] = [
  { id: "claude-opus", label: "Opus", backend: "claude", effortLevels: ["low", "high"] },
];
const agent = {
  id: "alice",
  name: "Alice",
  model: "claude-opus",
  avatar: "avatars/Alice.jpg",
  color: "#888",
  isDefault: true,
};
function workspace(id: string, over: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name: id,
    project: "repo",
    cwd: "/repo",
    hostId: "local",
    git: null,
    pr: null,
    agents: [agent],
    messages: [],
    createdAt: 1,
    ...over,
  };
}

const conversation = (id: string, over: Partial<Workspace> = {}) =>
  workspace(id, { project: "", cwd: "", task: true, ...over });
const draft = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const editorTabs = () => within(screen.getByRole("tablist", { name: "Workspace tabs" }));
const openTabNames = () =>
  editorTabs()
    .getAllByRole("tab")
    .map((tab) => tab.textContent);
const sheets = () => Array.from(document.head.querySelectorAll("style[data-theme-styles]"));
const headStyles = () =>
  Array.from(document.head.querySelectorAll("style"), (style) => style.textContent).join("\n");
let stopAppearance: (() => void) | undefined;

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  cleanup();
  stopAppearance?.();
  stopAppearance = undefined;
  document.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function launch({ mobile = false, hash }: { mobile?: boolean; hash?: string } = {}) {
  const media = Object.assign(new EventTarget(), { matches: mobile });
  const desktopQuery = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) => (query === PHONE ? media : desktopQuery));
  if (hash) history.replaceState(null, "", hash);
  stopAppearance = startAppearance();
  await appearanceReady();
  const { container } = render(<App />);
  const socket = FakeSocket.instances.at(-1)!;
  const receive = (frame: unknown) => act(() => socket.receive(frame));
  const open = () => act(() => socket.open());
  const init = (workspaces: Workspace[] = [], projects: Project[] = []) =>
    receive({
      type: "init",
      workspaces,
      projects,
      hosts,
      config: { presets: [], models, commands: [] },
    });
  const resize = (matches: boolean) =>
    act(async () => {
      media.matches = matches;
      media.dispatchEvent(new Event("change"));
      await appearanceReady();
    });
  return { container, socket, receive, open, init, resize };
}

async function openTranscript(hash: string, mobile = false) {
  const { init, open, receive, resize } = await launch({ hash, mobile });
  open();
  init([workspace("alpha", { git: { branch: "main", dirty: 1, ahead: 0, behind: 0 } })]);
  receive({
    type: "workspace_messages",
    workspaceId: "alpha",
    hasMore: false,
    messages: [
      {
        id: "first",
        kind: "user",
        status: "done",
        timestamp: 10,
        agentId: null,
        content: "Question",
      },
      {
        id: "second",
        kind: "agent",
        status: "done",
        timestamp: 11,
        agentId: "alice",
        content: "See `src/result.ts:8`",
      },
    ],
  });
  return resize;
}

it.each(["bloom", "workbench"] as const)(
  "%s scopes plugin toolbars and keeps launcher and standalone views isolated",
  async (theme) => {
    const { container, open, init, receive } = await launch({
      mobile: theme === "bloom",
      hash: "#/workspace/lead",
    });
    await act(async () => {
      updateAppearance({ theme });
      await appearanceReady();
    });
    const project: Project = {
      id: "repo",
      name: "Repo",
      root: "/repo",
      createdAt: 1,
      leadWorkspaceId: "lead",
      objectives: [],
    };
    open();
    init(
      [
        workspace("lead", {
          view: { viewId: "launcher-app", mode: "launcher" },
          projectLink: { projectId: project.id, role: "lead" },
        }),
        workspace("worker", { projectLink: { projectId: project.id, role: "worker" } }),
        workspace("dashboard", {
          agents: [],
          view: { viewId: "pure-app", mode: "standalone" },
          projectLink: { projectId: project.id, role: "worker", unreported: true },
        }),
      ],
      [project],
    );
    const hash = "a".repeat(64);
    const approval = {
      kind: "plugin_approval",
      id: crypto.randomUUID(),
      hash,
      state: "pending",
      reasons: [],
      files: [],
      createdAt: 1,
    };
    const summary = {
      hash,
      plugin: {
        id: "repo",
        version: "1",
        commands: [],
        views: [],
        probes: [{ id: "health", status: "up" }],
        triggerStates: [{ id: "check", running: 0, enabled: true, type: "cron" }],
      },
    };
    for (const [workspaceId, viewId] of [
      ["lead", "launcher-app"],
      ["worker", null],
      ["dashboard", "pure-app"],
    ] as const) {
      receive({
        type: "plugin_state",
        workspaceId,
        approvals: [approval],
        summary,
        view: viewId
          ? {
              id: "shared-widget-id",
              hash,
              revision: 0,
              ui: { kind: "web_app", viewId, actions: [] },
            }
          : undefined,
      });
    }
    const bundle = (workspaceId: string) => ({
      type: "plugin_web_app",
      workspaceId,
      widgetId: "shared-widget-id",
      hash,
      bundle: { entry: "index.html", assets: { "index.html": "PHA+aGk8L3A+" } },
    });
    receive(bundle("lead"));
    expect(screen.getByText("Plugin approval")).toBeTruthy();
    expect(screen.getByText("Triggers (1)")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Workspace presentation" })).toBeNull();
    const openView = () => {
      if (theme === "bloom") {
        const toolbar = container.querySelector(".header-rail");
        expect(toolbar?.querySelectorAll("button")).toHaveLength(4);
        const entry = toolbar?.querySelector('[aria-label="Open view"]');
        expect(entry).toBeTruthy();
        fireEvent.click(entry!);
      } else {
        const entry = screen.getByRole("button", { name: "Open view" });
        expect(entry.closest(".wb-editor-actions")).toBeTruthy();
        fireEvent.click(entry);
      }
    };
    openView();
    const firstFrame = screen.getByTitle("launcher-app");
    if (theme === "workbench") {
      const inspector = screen.getByRole("complementary", { name: "Inspector" });
      expect(inspector.contains(firstFrame)).toBe(true);
      expect(within(inspector).getByRole("tab", { name: "Files" })).toBeTruthy();
      expect(within(inspector).getByRole("tab", { name: "Changes" })).toBeTruthy();
      expect(within(inspector).getByRole("tab", { name: /Tasks/ })).toBeTruthy();
      expect(
        within(inspector).getByRole("tab", { name: "launcher-app", selected: true }),
      ).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
    } else {
      const side = container.querySelector(".side-panel");
      expect(side?.contains(firstFrame)).toBe(true);
      expect(container.querySelector(".input-area")).toBeTruthy();
    }
    receive(bundle("dashboard"));
    expect(screen.getByTitle("launcher-app")).toBe(firstFrame);
    expect(screen.queryByTitle("pure-app")).toBeNull();
    if (theme === "workbench") {
      fireEvent.click(screen.getByRole("button", { name: "Close inspector" }));
      expect(screen.queryByTitle("launcher-app")).toBeNull();
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Close launcher-app" }));
      expect(screen.queryByTitle("launcher-app")).toBeNull();
    }
    openView();
    if (theme === "workbench") {
      const inspector = screen.getByRole("complementary", { name: "Inspector" });
      fireEvent.click(within(inspector).getByRole("tab", { name: "Files" }));
      expect(screen.queryByTitle("launcher-app")).toBeNull();
      openView();
    }
    const goTo = (id: string) =>
      act(() => {
        history.pushState(null, "", "#/workspace/" + id);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
    goTo("dashboard");
    expect(screen.queryByTitle("launcher-app")).toBeNull();
    expect(screen.getByTitle("pure-app")).not.toBe(firstFrame);
    expect(screen.queryByRole("group", { name: "Workspace presentation" })).toBeNull();
    expect(
      container.querySelector(".input-area, .wb-composer-dock, .plugin-probes, .git-bar"),
    ).toBeNull();
    expect(screen.queryByText("Plugin approval")).toBeNull();
    expect(screen.queryByText("Triggers (1)")).toBeNull();
    expect(screen.getByRole("button", { name: "Open workspaces" })).toBeTruthy();
    goTo("worker");
    expect(screen.queryByTitle("pure-app")).toBeNull();
    expect(screen.queryByText("Plugin approval")).toBeNull();
    expect(screen.queryByText("Triggers (1)")).toBeNull();
    goTo("lead");
    expect(screen.queryByTitle("launcher-app")).toBeNull();
    expect(screen.getByText("Plugin approval")).toBeTruthy();
  },
);

it.each(["changes", "files"])(
  "opens %s from the transcript while Devices is visible",
  async (panel) => {
    vi.stubGlobal("fetch", (url: string) =>
      Promise.resolve(
        Response.json(
          url.startsWith("api/diff")
            ? { files: [] }
            : { kind: "dir", path: ".", entries: [], truncated: false },
        ),
      ),
    );
    await openTranscript("#/workspace/alpha/changes");
    fireEvent.click(await screen.findByRole("tab", { name: /Devices/ }));
    expect(location.hash).toBe("#/devices");
    fireEvent.click(
      await screen.findByRole("button", {
        name: panel === "changes" ? /Git changes for main/ : /src\/result\.ts:8/,
      }),
    );
    await waitFor(() =>
      expect(location.hash).toBe(
        "#/workspace/alpha/" + (panel === "changes" ? "changes" : "files/src/result.ts?line=8"),
      ),
    );
    expect(
      screen.getByRole("tab", { selected: true, name: panel === "changes" ? /Changes/ : /Files/ }),
    ).toBeTruthy();
  },
);

it.each(["My messages", "Bloom to Workbench"])(
  "does not replay a completed message jump after %s",
  async (scenario) => {
    const scroll = vi.fn();
    const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      value: scroll,
      configurable: true,
    });
    try {
      const resize = await openTranscript(
        "#/workspace/alpha/message/first",
        scenario === "Bloom to Workbench",
      );
      await screen.findByText("Question");
      const jumped = () =>
        scroll.mock.contexts.filter((n) => n instanceof HTMLElement && n.id === "msg-first").length;
      await waitFor(() => expect(jumped()).toBeGreaterThan(0));
      const previous = jumped();
      if (scenario === "Bloom to Workbench") {
        await resize(false);
        expect(document.querySelector(".wb-root #msg-first")).toBeTruthy();
        expect(jumped()).toBe(previous);
        return;
      }
      const toggle = screen.getByRole("button", { name: "My messages" });
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("false"));
      expect(jumped()).toBe(previous);
    } finally {
      if (before) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", before);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  },
);

it("keeps a Windows drive root when following a relative Markdown link above it", async () => {
  const paths: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    const path = new URL(url, document.baseURI).searchParams.get("path")!;
    paths.push(path);
    return Promise.resolve(
      Response.json(
        path === "D:/README.md"
          ? { kind: "text", path, content: "[Guide](../guide.md)", size: 20, truncated: false }
          : { kind: "dir", path, entries: [], truncated: false },
      ),
    );
  });
  const { init, open } = await launch({ hash: "#/workspace/alpha/files/D%3A/README.md" });
  open();
  init([workspace("alpha", { cwd: "D:/work" })]);
  fireEvent.click(await screen.findByText("Guide"));
  await waitFor(() => expect(paths).toContain("D:/guide.md"));
});

it("starts Bloom on a phone with no saved theme", async () => {
  const { container, open, init } = await launch({ mobile: true });
  open();
  init();
  expect(localStorage.getItem(appearanceKey)).toBeNull();
  expect(document.documentElement.dataset).toMatchObject({ theme: "bloom", layout: "expressive" });
  expect(container.querySelector(".app")).not.toBeNull();
  expect(container.querySelector(".wb-root")).toBeNull();
  expect(headStyles()).toContain("@keyframes bloom-lift");
  expect(headStyles()).not.toContain(".wb-root");
});

it("starts Workbench on desktop and opens project creation from an empty workspace list", async () => {
  const { container, open, init, receive, socket } = await launch();
  const stage = within(screen.getByRole("region", { name: "Start a workspace" }));
  expect(localStorage.getItem(appearanceKey)).toBeNull();
  expect(document.documentElement.dataset).toMatchObject({
    theme: "workbench",
    layout: "standalone",
  });
  expect(container.querySelector(".wb-root")).not.toBeNull();
  expect(container.querySelector(".app")).toBeNull();
  expect(stage.getByRole("status").textContent).toBe("Connecting to center…");
  expect(stage.queryByRole("button", { name: "New conversation" })).toBeNull();
  open();
  expect(stage.getByRole("status").textContent).toBe("Loading workspaces…");
  init();
  expect(stage.getByRole("button", { name: "New conversation" })).toBeTruthy();
  expect(stage.getByRole("button", { name: "Browse device files" })).toBeTruthy();
  fireEvent.click(stage.getByRole("button", { name: "New project" }));
  expect(location.hash).toBe("#/start/project");
  const form = within(screen.getByRole("dialog", { name: "New project" }));
  fireEvent.change(form.getByLabelText("Host"), { target: { value: "local" } });
  fireEvent.change(form.getByLabelText("Name"), { target: { value: "Atlas" } });
  fireEvent.change(form.getByLabelText("Path"), { target: { value: "/atlas" } });
  fireEvent.click(form.getByRole("button", { name: "Create" }));
  expect(socket.frames()).toContainEqual({
    type: "create_project",
    name: "Atlas",
    path: "/atlas",
    hostId: "local",
  });
  await waitFor(() => expect(location.hash).toBe("#/"));
  receive({
    type: "workspace_created",
    workspace: workspace("lead", {
      name: "Atlas · lead",
      projectLink: { projectId: "atlas", role: "lead" },
    }),
  });
  expect(screen.queryByRole("tablist", { name: "Workspace tabs" })).toBeNull();
  receive({
    type: "project_updated",
    project: {
      id: "atlas",
      name: "Atlas",
      root: "/atlas",
      leadWorkspaceId: "lead",
      createdAt: 1,
      objectives: [],
    },
  });
  expect(location.hash).toBe("#/workspace/lead");
  expect(editorTabs().getByRole("tab", { name: "Atlas · lead", selected: true })).toBeTruthy();
});

it("keeps Workbench at the start stage after closing the last tab, across server updates and reload", async () => {
  const first = conversation("first");
  const second = conversation("second");
  const { open, init, receive, socket } = await launch({ hash: "#/workspace/first" });
  open();
  init([first, second]);
  fireEvent.click(screen.getByRole("button", { name: "second" }));
  expect(openTabNames()).toEqual(["first", "second"]);
  fireEvent.click(editorTabs().getByRole("button", { name: "Close second tab" }));
  expect(editorTabs().getByRole("tab", { name: "first", selected: true })).toBeTruthy();
  fireEvent.click(editorTabs().getByRole("button", { name: "Close first tab" }));
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(screen.queryByRole("tablist", { name: "Workspace tabs" })).toBeNull();
  expect(localStorage.getItem(tabsKey)).toBe("[]");
  receive({ type: "workspace_updated", workspace: { ...first, name: "First updated" } });
  init([first, second, conversation("new")]);
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(
    socket
      .frames()
      .filter((frame) => frame.type === "delete_workspace" || frame.type === "archive_workspace"),
  ).toEqual([]);

  cleanup();
  stopAppearance?.();
  const reload = await launch({ hash: "#/" });
  reload.open();
  reload.init([first, second]);
  reload.receive({ type: "error", message: "Earlier request failed" });
  expect(location.hash).toBe("#/");
  const start = within(screen.getByRole("region", { name: "Start a workspace" }));
  fireEvent.click(start.getByRole("button", { name: "New conversation" }));
  const form = within(screen.getByRole("dialog", { name: "New conversation" }));
  fireEvent.change(form.getByLabelText("Title"), { target: { value: "created" } });
  fireEvent.change(form.getByLabelText("Device"), { target: { value: "local" } });
  fireEvent.change(form.getByLabelText("Model"), { target: { value: "claude-opus" } });
  fireEvent.click(form.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(location.hash).toBe("#/"));
  reload.receive({
    type: "workspace_created",
    workspace: conversation("background"),
  });
  expect(location.hash).toBe("#/");
  reload.receive({ type: "workspace_created", workspace: conversation("created") });
  await waitFor(() => expect(location.hash).toBe("#/workspace/created"));
  expect(openTabNames()).toEqual(["created"]);
  fireEvent.click(editorTabs().getByRole("button", { name: "Close created tab" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Conversations" }));
  fireEvent.click(sidebar.getByRole("button", { name: "second" }));
  expect(openTabNames()).toEqual(["second"]);
  expect(location.hash).toBe("#/workspace/second");
});

it("restores tabs and their modes, adds a session deep link, and prunes missing sessions on init and reconnect", async () => {
  const project: Project = {
    id: "atlas",
    name: "Atlas",
    root: "/atlas",
    leadWorkspaceId: "lead",
    createdAt: 1,
    objectives: [],
  };
  const lead = workspace("lead", { projectLink: { projectId: "atlas", role: "lead" } });
  const scratch = conversation("scratch");
  const deepLink = conversation("deep-link");
  const leadTab = { kind: "workspace", id: "lead", mode: "board" };
  const scratchTab = { kind: "workspace", id: "scratch", mode: "chat" };
  const deepTab = { kind: "workspace", id: "deep-link", mode: "chat" };
  const stored = JSON.stringify([
    leadTab,
    { kind: "workspace", id: "deleted", mode: "chat" },
    scratchTab,
    { ...leadTab, mode: "chat" },
    null,
  ]);
  localStorage.setItem(tabsKey, stored);
  const { open, init } = await launch({ hash: "#/workspace/deep-link" });
  open();
  expect(localStorage.getItem(tabsKey)).toBe(stored);
  init([lead, scratch, deepLink], [project]);
  expect(openTabNames()).toEqual(["lead", "scratch", "deep-link"]);
  expect(editorTabs().getByRole("tab", { name: "deep-link", selected: true })).toBeTruthy();
  expect(localStorage.getItem(tabsKey)).toBe(JSON.stringify([leadTab, scratchTab, deepTab]));
  fireEvent.click(editorTabs().getByRole("tab", { name: "lead" }));
  expect(location.hash).toBe("#/project/atlas/board");
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();

  cleanup();
  stopAppearance?.();
  const reload = await launch({ hash: "#/" });
  reload.open();
  reload.init([lead, scratch, deepLink], [project]);
  expect(openTabNames()).toEqual(["lead", "scratch", "deep-link"]);
  expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
  expect(location.hash).toBe("#/project/atlas/board");
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  vi.useFakeTimers();
  try {
    act(() => reload.socket.drop());
    expect(openTabNames()).toEqual(["lead", "scratch", "deep-link"]);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    const reconnected = FakeSocket.instances.at(-1)!;
    expect(reconnected).not.toBe(reload.socket);
    act(() => {
      reconnected.open();
      reconnected.receive({
        type: "init",
        workspaces: [lead, deepLink],
        projects: [project],
        hosts,
        config: { presets: [], models, commands: [] },
      });
    });
    expect(openTabNames()).toEqual(["lead", "deep-link"]);
    expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
    expect(localStorage.getItem(tabsKey)).toBe(JSON.stringify([leadTab, deepTab]));
  } finally {
    vi.useRealTimers();
  }
});

it("honors a valid Board URL on reload when its previous workspace was deleted", async () => {
  const project: Project = {
    id: "atlas",
    name: "Atlas",
    root: "/atlas",
    leadWorkspaceId: "lead",
    createdAt: 1,
    objectives: [],
  };
  const lead = workspace("lead", { projectLink: { projectId: project.id, role: "lead" } });
  const worker = workspace("worker", { projectLink: { projectId: project.id, role: "worker" } });
  const first = await launch({ hash: "#/workspace/worker" });
  first.open();
  first.init([lead, worker], [project]);
  fireEvent.click(editorTabs().getByRole("button", { name: "Show Board for worker" }));
  expect(editorTabs().getByRole("tab", { name: "worker", selected: true })).toBeTruthy();
  expect(location.hash).toBe("#/project/atlas/board");

  cleanup();
  stopAppearance?.();
  const reload = await launch();
  reload.open();
  reload.init([lead], [project]);
  expect(location.hash).toBe("#/project/atlas/board");
  expect(openTabNames()).toEqual(["lead"]);
  expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

async function openSavedAtlas(
  hash: string,
  {
    objectives = [],
    mode = "board",
  }: { objectives?: Project["objectives"]; mode?: "chat" | "board" } = {},
) {
  const project: Project = {
    id: "atlas",
    name: "Atlas",
    root: "/atlas",
    leadWorkspaceId: "lead",
    createdAt: 1,
    objectives,
  };
  const lead = workspace("lead", { projectLink: { projectId: project.id, role: "lead" } });
  const saved = JSON.stringify([
    { kind: "workspace", id: "scratch", mode: "chat" },
    { kind: "workspace", id: lead.id, mode },
  ]);
  localStorage.setItem(tabsKey, saved);
  localStorage.setItem("activeWsId", lead.id);
  const { open, init } = await launch({ hash });
  open();
  init([conversation("scratch"), lead], [project]);
  return saved;
}

it.each(["#/devices", "#/drawer"])(
  "keeps the cold %s deep link when a Board tab was selected",
  async (hash) => {
    const saved = await openSavedAtlas(hash);
    expect(location.hash).toBe(hash);
    expect(openTabNames()).toEqual(["scratch", "lead"]);
    expect(localStorage.getItem(tabsKey)).toBe(saved);
    if (hash === "#/devices") {
      const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
      expect(inspector.getByRole("tab", { name: "Devices", selected: true })).toBeTruthy();
      expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
      fireEvent.click(inspector.getByRole("button", { name: "Close inspector" }));
    } else fireEvent.click(editorTabs().getByRole("tab", { name: "lead" }));
    expect(location.hash).toBe("#/project/atlas/board");
    expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  },
);

it.each(["cold open", "Back and Forward"])(
  "closes Devices on the first Esc after %s and preserves the Board detail",
  async (entry) => {
    const saved = await openSavedAtlas("#/devices", {
      objectives: [
        {
          id: "delivery/release",
          area: "delivery",
          title: "Release the build",
          goal: "Ship to users",
          status: "active",
          priority: "normal",
          tasks: [],
          dependsOn: [],
          decisions: [],
          sessions: ["lead"],
          updatedAt: 1,
        },
      ],
    });
    if (entry === "Back and Forward") {
      act(() => history.back());
      await waitFor(() => expect(location.hash).toBe("#/project/atlas/board"));
      const board = screen.getByRole("region", { name: "Atlas board" });
      expect(board.contains(document.activeElement)).toBe(true);
      act(() => history.forward());
      await waitFor(() => expect(location.hash).toBe("#/devices"));
    }

    const board = screen.getByRole("region", { name: "Atlas board" });
    const detail = within(board).getByRole("complementary", { name: "Release the build" });
    const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
    const devices = inspector.getByRole("tab", { name: "Devices", selected: true });
    const focused = document.activeElement!;
    fireEvent.keyDown(focused, { key: "Escape" });
    expect(location.hash).toBe("#/project/atlas/board");
    expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
    expect(screen.getByRole("region", { name: "Atlas board" })).toBe(board);
    expect(within(board).getByRole("complementary", { name: "Release the build" })).toBe(detail);
    expect(board.contains(focused)).toBe(false);
    if (entry === "Back and Forward") expect(focused).toBe(devices);
    expect(localStorage.getItem(tabsKey)).toBe(saved);
  },
);

it.each([
  ["#/start/conversation", "New conversation"],
  ["#/settings/appearance", "Settings"],
])("leaves focus in the foreground dialog at %s when restoring a Board", async (hash, name) => {
  const saved = await openSavedAtlas(hash);
  const dialog = screen.getByRole("dialog", { name });
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(location.hash).toBe(hash);
  expect(localStorage.getItem(tabsKey)).toBe(saved);
});

it.each([
  { hash: "#/start/conversation", mode: "board", parent: "#/project/atlas/board" },
  { hash: "#/settings/appearance", mode: "board", parent: "#/project/atlas/board" },
  { hash: "#/settings/appearance", mode: "chat", parent: "#/workspace/lead" },
] as const)(
  "restores the selected $mode tab on Back from cold $hash",
  async ({ hash, mode, parent }) => {
    const saved = await openSavedAtlas(hash, { mode });
    expect(location.hash).toBe(hash);

    act(() => history.back());
    await waitFor(() => expect(location.hash).toBe(parent));
    expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
    expect(localStorage.getItem(tabsKey)).toBe(saved);
  },
);

it("restores the selected Board when Back leaves cold Devices for its empty parent route", async () => {
  const saved = await openSavedAtlas("#/devices");
  expect(location.hash).toBe("#/devices");
  const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
  expect(inspector.getByRole("tab", { name: "Devices", selected: true })).toBeTruthy();

  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/project/atlas/board"));
  expect(editorTabs().getByRole("tab", { name: "lead", selected: true })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
  expect(localStorage.getItem(tabsKey)).toBe(saved);

  fireEvent.click(editorTabs().getByRole("button", { name: "Close scratch tab" }));
  fireEvent.click(editorTabs().getByRole("button", { name: "Close lead tab" }));
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(localStorage.getItem(tabsKey)).toBe("[]");
});

it("keeps the start stage after closing all tabs directly from cold Devices", async () => {
  await openSavedAtlas("#/devices");
  fireEvent.click(editorTabs().getByRole("button", { name: "Close scratch tab" }));
  expect(location.hash).toBe("#/devices");
  fireEvent.click(editorTabs().getByRole("button", { name: "Close lead tab" }));
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(screen.queryByRole("tablist", { name: "Workspace tabs" })).toBeNull();
  expect(localStorage.getItem(tabsKey)).toBe("[]");
});

it("returns to the start stage when Devices was opened without a selected session", async () => {
  localStorage.setItem(tabsKey, "[]");
  const { open, init } = await launch({ hash: "#/" });
  open();
  init([conversation("scratch")]);
  fireEvent.click(screen.getByRole("button", { name: "Command Palette" }));
  const palette = within(screen.getByRole("dialog", { name: "Command Palette" }));
  fireEvent.change(palette.getByRole("combobox"), { target: { value: "scratch" } });
  fireEvent.click(palette.getByRole("option", { name: /scratch/ }));
  expect(location.hash).toBe("#/workspace/scratch");

  act(() => history.back());
  const start = await screen.findByRole("region", { name: "Start a workspace" });
  expect(openTabNames()).toEqual(["scratch"]);
  fireEvent.click(within(start).getByRole("button", { name: "Browse device files" }));
  expect(location.hash).toBe("#/devices");
  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/"));
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(editorTabs().queryByRole("tab", { selected: true })).toBeNull();
  expect(openTabNames()).toEqual(["scratch"]);
});

it.each(["damaged", "blocked"])("opens Workbench tabs with %s stored data", async (storage) => {
  if (storage === "damaged") localStorage.setItem(tabsKey, "{broken");
  else {
    const read = localStorage.getItem.bind(localStorage);
    const write = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "getItem").mockImplementation((key) => {
      if (key === tabsKey) throw new DOMException("Storage unavailable", "SecurityError");
      return read(key);
    });
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key === tabsKey) throw new DOMException("Storage unavailable", "SecurityError");
      write(key, value);
    });
  }
  const { open, init } = await launch({ hash: "#/workspace/one" });
  open();
  init([conversation("one"), conversation("two")]);
  fireEvent.click(screen.getByRole("button", { name: "two" }));
  expect(openTabNames()).toEqual(["one", "two"]);
  expect(editorTabs().getByRole("tab", { name: "two", selected: true })).toBeTruthy();
});

it.each(["bloom", "one-dark"])(
  "preserves automatic session selection for %s with empty Workbench tabs",
  async (theme) => {
    localStorage.setItem(tabsKey, "[]");
    localStorage.setItem(appearanceKey, JSON.stringify({ theme }));
    const { open, init } = await launch({ mobile: theme === "bloom", hash: "#/" });
    open();
    init([conversation("first")]);
    expect(document.documentElement.dataset.theme).toBe(theme);
    expect(location.hash).toBe("#/workspace/first");
    expect(screen.queryByRole("tablist", { name: "Workspace tabs" })).toBeNull();
  },
);

it("uses the Workbench palette on the shell and the standalone Settings dialog", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const { container, open, init, resize } = await launch({ hash: "#/" });
  open();
  init();
  const shell = container.querySelector(".wb-root")!;
  const chrome = getComputedStyle(shell);
  expect(chrome.backgroundColor).toBe("var(--bg-chrome)");
  expect(chrome.getPropertyValue("--bg-chrome")).toBe("#010409");
  const stage = getComputedStyle(screen.getByRole("main"));
  expect(stage.backgroundColor).toBe("var(--bg-canvas)");
  expect(stage.getPropertyValue("--bg-canvas")).toBe("#0d1117");
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("alert");
  const settings = screen.getByRole("dialog", { name: "Settings" });
  const layer = settings.closest("[data-standalone-settings]")!;
  expect(shell.contains(settings)).toBe(false);
  expect(getComputedStyle(layer).getPropertyValue("--accent-solid")).toBe("#1f6feb");
  const panel = getComputedStyle(settings);
  expect(panel.backgroundColor).toBe("var(--bg-popover)");
  expect(panel.getPropertyValue("--bg-popover")).toBe("var(--bg-surface)");
  expect(panel.getPropertyValue("--bg-surface")).toBe("#161b22");
  await resize(true);
  expect(settings.closest("[data-standalone-settings]")).toBeNull();
  expect(headStyles()).not.toMatch(/data-theme="workbench"/);
});

it("follows search, palette and drawer destinations while respecting manual sidebar navigation", async () => {
  const project: Project = {
    id: "atlas",
    name: "Atlas",
    root: "/atlas",
    leadWorkspaceId: "lead",
    createdAt: 1,
    objectives: [],
  };
  const lead = workspace("lead", {
    name: "Atlas Leader",
    projectLink: { projectId: project.id, role: "lead" },
  });
  const worker = workspace("worker", {
    name: "Atlas Worker",
    projectLink: { projectId: project.id, role: "worker" },
  });
  const { open, init, receive, socket } = await launch({ hash: "#/workspace/note" });
  open();
  init([conversation("note"), lead, worker], [project]);
  const bar = within(screen.getByRole("navigation", { name: "Activity Bar" }));
  const crumbs = () => within(screen.getByRole("navigation", { name: "Project breadcrumb" }));
  const expectDrill = () => {
    expect(crumbs().getByText("Atlas").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("region", { name: "Atlas sessions" })).toBeTruthy();
  };
  function jumpWithPalette() {
    fireEvent.click(screen.getByRole("button", { name: "Command Palette" }));
    const palette = within(screen.getByRole("dialog", { name: "Command Palette" }));
    fireEvent.change(palette.getByRole("combobox"), { target: { value: "Atlas Leader" } });
    fireEvent.click(palette.getByRole("option", { name: /Atlas Leader/ }));
  }
  function follow(hash: string) {
    act(() => {
      history.pushState(null, "", hash);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  }
  fireEvent.click(bar.getByRole("button", { name: "Search" }));
  const search = screen.getByRole("searchbox", { name: "Search workspace history" });
  fireEvent.change(search, { target: { value: "follow up" } });
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({ type: "search", query: "follow up" }),
  );
  receive({
    type: "search_results",
    query: "follow up",
    hits: [
      {
        workspaceId: worker.id,
        workspaceName: worker.name,
        messageId: "m",
        timestamp: 1,
        snippet: "follow up",
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: /Atlas Worker.*follow up/ }));
  expect(location.hash).toBe("#/workspace/worker/message/m");
  expectDrill();
  fireEvent.click(crumbs().getByRole("button", { name: "Projects" }));
  receive({ type: "workspace_updated", workspace: { ...worker, unread: 3 } });
  expect(crumbs().getByText("Projects").getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("region", { name: "Atlas sessions" })).toBeNull();
  expect(location.hash).toBe("#/workspace/worker/message/m");

  fireEvent.click(bar.getByRole("button", { name: "Hosts" }));
  receive({ type: "workspace_updated", workspace: { ...worker, unread: 4 } });
  expect(screen.getByRole("complementary", { name: "Hosts" })).toBeTruthy();
  jumpWithPalette();
  expect(location.hash).toBe("#/workspace/lead");
  expectDrill();

  fireEvent.click(bar.getByRole("button", { name: "Conversations" }));
  jumpWithPalette();
  expect(location.hash).toBe("#/workspace/lead");
  expectDrill();
  fireEvent.click(bar.getByRole("button", { name: "Search" }));
  receive({ type: "workspace_updated", workspace: { ...lead, unread: 1 } });
  expect(screen.getByRole("complementary", { name: "Search" })).toBeTruthy();

  const toggle = screen.getByRole("button", { name: "Toggle Primary Side Bar" });
  fireEvent.click(toggle);
  follow("#/workspace/lead/drawer");
  expectDrill();
  fireEvent.click(crumbs().getByRole("button", { name: "Projects" }));
  receive({ type: "workspace_updated", workspace: { ...lead, unread: 2 } });
  expect(crumbs().getByText("Projects").getAttribute("aria-current")).toBe("page");
  fireEvent.click(toggle);
  follow("#/workspace/note/drawer");
  expect(screen.getByRole("complementary", { name: "Conversations" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "note", current: true })).toBeTruthy();
  follow("#/workspace/worker");
  expectDrill();
});

it("unmounts each theme's styles and keeps the active file route and draft across breakpoints", async () => {
  const fetcher = vi.fn((url: string) => {
    const path = new URL(url, document.baseURI).searchParams.get("path");
    return Promise.resolve(
      Response.json(
        path?.endsWith("report.txt")
          ? { kind: "text", path, content: "Report body\n", size: 12, truncated: false }
          : { kind: "dir", path, entries: [], truncated: false },
      ),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const hash = "#/workspace/alpha/files/src/report.txt?line=2";
  const { container, socket, open, init, resize } = await launch({ hash });
  open();
  init([workspace("alpha")]);
  await screen.findByText("Report body");
  fireEvent.change(draft(), { target: { value: "Keep this draft" } });
  const workbench = sheets();
  expect(workbench.length).toBeGreaterThan(0);
  expect(headStyles()).toContain(".wb-root .wb-titlebar");
  expect(headStyles()).not.toMatch(/\.sidebar-overlay|@keyframes bloom-lift/);
  expect(location.hash).toBe(hash);
  act(() => updateAppearance({ theme: "workbench" }));

  await resize(true);
  const bloom = sheets();
  expect(bloom.length).toBeGreaterThan(0);
  expect(workbench.every((sheet) => !sheet.isConnected)).toBe(true);
  expect(headStyles()).toContain(".sidebar-overlay");
  expect(headStyles()).toContain("@keyframes bloom-lift");
  expect(headStyles()).not.toContain(".wb-root");
  expect(container.querySelector(".wb-root")).toBeNull();
  expect(container.querySelector<HTMLTextAreaElement>(".chat-input")?.value).toBe(
    "Keep this draft",
  );
  expect(localStorage.getItem(appearanceKey)).toBe(JSON.stringify({ theme: "workbench" }));
  expect(location.hash).toBe(hash);
  await screen.findByText("Report body");

  await resize(false);
  expect(bloom.every((sheet) => !sheet.isConnected)).toBe(true);
  expect(headStyles()).toContain(".wb-root .wb-titlebar");
  expect(headStyles()).not.toMatch(/\.sidebar-overlay|@keyframes bloom-lift/);
  expect(document.documentElement.dataset.tone).toBeUndefined();
  expect(document.documentElement.style.getPropertyValue("--reading-size")).toBe("");
  expect(container.querySelector(".app")).toBeNull();
  expect(draft().value).toBe("Keep this draft");
  expect(location.hash).toBe(hash);
  await screen.findByText("Report body");
  expect(FakeSocket.instances).toEqual([socket]);
});

it("browses a versioned device share and downloads over P2P from the zero-workspace page", async () => {
  const target = { device: "mac", share: share.id, version: share.version };
  const bytes = Uint8Array.of(0, 128, 255);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = "cd32e532-b5d6-4a80-88d0-0edcb235e2d6";
  const transfer = vi.fn();
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("api/transfer?")) {
      if (typeof init?.body !== "string") throw new Error("Expected a JSON transfer request");
      const request = JSON.parse(init.body) as { op: string };
      transfer(Object.fromEntries(new URL(url, document.baseURI).searchParams), request);
      return Promise.resolve(Response.json({ op: request.op, id, size: bytes.length, rtc: true }));
    }
    const path = new URL(url, document.baseURI).searchParams.get("path");
    const entry = { name: "book.bin", dir: false, size: bytes.length };
    return Promise.resolve(
      Response.json(
        path === "."
          ? { kind: "dir", path, entries: [entry], truncated: false }
          : { kind: "binary", path, size: entry.size },
      ),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.spyOn(peer, "hasReadyPeer").mockReturnValue(true);
  const read = vi.fn(() => Promise.resolve({ offset: 0, data: bytes, sha256 }));
  const close = vi.fn();
  vi.spyOn(peer, "peerTransfer").mockImplementation((_url, _id, _signal, status) => {
    status?.("direct");
    return { read, close, write: vi.fn(), roundTrip: vi.fn() };
  });
  const output = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
  const save = vi.fn(() => Promise.resolve({ createWritable: () => Promise.resolve(output) }));
  vi.stubGlobal("showSaveFilePicker", save);

  const { open, init, socket } = await launch();
  open();
  init();
  fireEvent.click(screen.getByRole("button", { name: "Browse device files" }));
  expect(location.hash).toBe("#/devices");
  const mac = within(screen.getByRole("region", { name: "Mac" }));
  fireEvent.click(mac.getByRole("button", { name: "Docs read-only" }));
  fireEvent.click(await screen.findByRole("button", { name: "book.bin" }));
  expect(await screen.findByText("Binary file · 3 B")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith({ suggestedName: "book.bin" });
  expect(peer.peerTransfer).toHaveBeenCalledWith(
    expect.stringMatching(/^api\/transfer\?/),
    id,
    expect.any(AbortSignal),
    expect.any(Function),
    { ws: target, hostId: "mac" },
  );
  expect(read).toHaveBeenCalledExactlyOnceWith(0, bytes.length);
  expect(output.write).toHaveBeenCalledExactlyOnceWith(bytes);
  expect(output.close).toHaveBeenCalledOnce();
  expect(output.abort).not.toHaveBeenCalled();
  expect(transfer.mock.calls).toEqual([
    [target, { op: "open", path: "book.bin" }],
    [target, { op: "cancel", id }],
  ]);
  expect(
    fetcher.mock.calls.every(([url]) => !url.includes("file/raw") && !url.includes("ws=")),
  ).toBe(true);
  expect(socket.frames().some((frame) => frame.type === "create_workspace")).toBe(false);
});

it("starts a conversation on the chosen device and recalls its model and effort", async () => {
  const { open, init, socket, receive } = await launch();
  open();
  init();
  fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
  const form = within(screen.getByRole("dialog", { name: "New conversation" }));
  fireEvent.change(form.getByLabelText("Device"), { target: { value: "mac" } });
  fireEvent.change(form.getByLabelText("Model"), { target: { value: "claude-opus" } });
  fireEvent.change(form.getByLabelText("Reasoning effort"), { target: { value: "high" } });
  const start = form.getByRole<HTMLButtonElement>("button", { name: "Start" });
  receive({ type: "hosts_update", hosts: [hosts[0]] });
  expect(start.disabled).toBe(true);
  receive({ type: "hosts_update", hosts });
  fireEvent.click(start);
  expect(socket.frames().filter((frame) => frame.type === "create_task")).toEqual([
    {
      type: "create_task",
      name: "Temporary conversation",
      hostId: "mac",
      model: "claude-opus",
      effort: "high",
    },
  ]);
  receive({
    type: "workspace_created",
    workspace: conversation("study", { name: "Temporary conversation", hostId: "mac" }),
  });
  await waitFor(() => expect(location.hash).toBe("#/workspace/study"));
  const conversations = within(screen.getByRole("region", { name: "Conversations" }));
  expect(
    conversations.getByRole("button", { name: "Temporary conversation" }).textContent,
  ).toContain("Mac");
  fireEvent.click(screen.getByRole("button", { name: "Devices · Mac" }));
  fireEvent.click(screen.getByRole("button", { name: "New chat on Mac" }));
  expect(location.hash).toBe("#/start/conversation?device=mac");
  const remembered = within(screen.getByRole("dialog", { name: "New conversation" }));
  expect(remembered.getByLabelText<HTMLSelectElement>("Device").value).toBe("mac");
  expect(remembered.getByLabelText<HTMLSelectElement>("Model").value).toBe("claude-opus");
  expect(remembered.getByLabelText<HTMLSelectElement>("Reasoning effort").value).toBe("high");
  fireEvent.change(remembered.getByLabelText("Device"), { target: { value: "local" } });
  expect(remembered.getByLabelText<HTMLSelectElement>("Model").value).toBe("");
});

it("puts only selected text from a versioned multi-device search into the current conversation", async () => {
  const path = "report.txt";
  const fetcher = vi.fn((url: string) => {
    const device = new URL(url, document.baseURI).searchParams.get("device");
    return Promise.resolve(
      Response.json({
        kind: "text",
        path,
        content: `${device} private`,
        size: 14,
        truncated: false,
      }),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const { open, init, socket, receive } = await launch({ hash: "#/workspace/study" });
  open();
  init([conversation("study"), conversation("other", { hostId: "mac" })]);
  fireEvent.change(draft(), { target: { value: "Compare" } });
  fireEvent.click(screen.getByRole("button", { name: "Devices · Local" }));
  fireEvent.click(screen.getByRole("button", { name: "Search across devices" }));
  const dialog = within(screen.getByRole("dialog", { name: "Allow task search" }));
  for (const host of hosts)
    fireEvent.change(dialog.getByLabelText(host.label), { target: { value: share.id } });
  fireEvent.click(dialog.getByRole("button", { name: "Allow once" }));
  const targets = hosts.map(({ id: device }) => ({
    device,
    share: share.id,
    version: share.version,
  }));
  expect(socket.frames().filter((frame) => frame.type === "grant_task_search")).toEqual([
    { type: "grant_task_search", requestId: 1, workspaceId: "study", agentId: agent.id, targets },
  ]);
  const revision = (index: number) => String(index).repeat(64);
  receive({
    type: "task_search_status",
    requestId: 1,
    workspaceId: "study",
    agentId: agent.id,
    state: "done",
    runs: hosts
      .map(({ id: device }, index) => ({
        device,
        status: "done",
        result: {
          partial: false,
          files: [{ path, size: 14, modified: 42, revision: revision(index) }],
        },
      }))
      .reverse(),
  });
  expect(fetcher).not.toHaveBeenCalled();
  for (const [index, host] of hosts.entries()) {
    const result = screen.getByText(`${host.label} · Docs · 1 match`);
    fireEvent.click(result);
    fireEvent.click(
      within(result.closest("details")!).getByRole("button", { name: /^report\.txt/ }),
    );
    const preview = await screen.findByRole("dialog", { name: "Shared files" });
    await within(preview).findByText(`${host.id} private`);
    const node = preview.querySelector(".code-text code")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, host.id.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(within(preview).getByRole("button", { name: /Add to draft/ }));
    expect(draft().value).toContain(
      `\`${host.label} · Docs · report.txt:1\`\n\`\`\`\n${host.id}\n\`\`\`\n`,
    );
    expect(
      Object.fromEntries(new URL(fetcher.mock.calls[index][0], document.baseURI).searchParams),
    ).toEqual({ ...targets[index], path, revision: revision(index) });
    expect(document.activeElement).toBe(draft());
  }
  expect(draft().value).toMatch(/^Compare\n\n/);
  expect(draft().value).not.toContain("private");
  expect(localStorage.getItem("agent-team.draft.study")).toBe(draft().value);
  expect(localStorage.getItem("agent-team.draft.other")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(location.hash).toBe("#/workspace/study");
  expect(socket.frames().some((frame) => frame.type === "send_message")).toBe(false);
});

it("upgrades a conversation in place and returns from Board Ask Lead to the focused draft", async () => {
  const session = conversation("study", { name: "Study" });
  const project: Project = {
    id: "p1",
    name: "Research",
    root: "",
    leadWorkspaceId: session.id,
    createdAt: 1,
    taskProject: true,
    objectives: [
      {
        id: "research/report",
        area: "research",
        title: "Write report",
        goal: "Summarize findings",
        status: "active",
        priority: "high",
        dependsOn: [],
        tasks: [],
        decisions: [],
        sessions: [],
        updatedAt: 1,
      },
    ],
  };
  const { open, init, receive, socket } = await launch({ hash: "#/workspace/study" });
  open();
  init([session]);
  fireEvent.change(draft(), { target: { value: "Question" } });
  fireEvent.click(screen.getByRole("button", { name: "Upgrade to project" }));
  const form = within(screen.getByRole("dialog", { name: "Upgrade to project" }));
  fireEvent.change(form.getByLabelText("Project name"), { target: { value: "Research" } });
  fireEvent.click(form.getByRole("button", { name: "Upgrade" }));
  expect(socket.frames()).toContainEqual({
    type: "promote_task",
    workspaceId: "study",
    name: "Research",
  });
  receive({ type: "project_updated", project });
  receive({
    type: "workspace_updated",
    workspace: { ...session, projectLink: { role: "lead", projectId: project.id } },
  });
  expect(location.hash).toBe("#/workspace/study");
  expect(draft().value).toBe("Question");
  expect(screen.queryByRole("button", { name: "Upgrade to project" })).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "Research sessions" })).getByRole("button", {
      name: "Study",
    }),
  ).toBeTruthy();
  const editor = within(screen.getByRole("tablist", { name: "Workspace tabs" }));
  expect(editor.getAllByRole("tab")).toEqual([editor.getByRole("tab", { name: "Study" })]);
  fireEvent.click(editor.getByRole("button", { name: "Show Board for Study", pressed: false }));
  expect(location.hash).toBe("#/project/p1/board");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  act(() => history.back());
  await waitFor(() => expect(draft().value).toBe("Question"));
  expect(location.hash).toBe("#/workspace/study");
  act(() => history.forward());
  await waitFor(() => expect(location.hash).toBe("#/project/p1/board"));
  fireEvent.click(screen.getByRole("button", { name: /Write report/ }));
  fireEvent.click(screen.getByRole("button", { name: "Ask Lead" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/study"));
  const input = draft();
  expect(input.value).toBe("Question\nAbout research/report: ");
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(input.value.length);
  expect(input.selectionEnd).toBe(input.value.length);
  expect(socket.frames().some((frame) => frame.type === "send_message")).toBe(false);
  fireEvent.click(editor.getByRole("button", { name: "Show Board for Study", pressed: false }));
  expect(screen.getByRole("region", { name: "Research board" })).toBeTruthy();
  receive({ type: "workspace_updated", workspace: session });
  receive({ type: "project_deleted", projectId: project.id });
  expect(editor.getByRole("tab", { name: "Study", selected: true })).toBeTruthy();
  expect(editor.queryByRole("button", { name: "Show Board for Study" })).toBeNull();
  expect(location.hash).toBe("#/workspace/study");
  expect(draft().value).toBe(input.value);
});
