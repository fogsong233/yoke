import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { setHideAgentCommands } from "../src/ui/commandPreference";
import type { HostInfo, Message, Project, Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";
import { mockOutbox } from "./ack-store";

const agent = {
  id: "a",
  name: "Architect",
  avatar: "glyph:diamond",
  color: "#999",
  model: "codex",
  isDefault: true,
};
const project: Project = {
  id: "p",
  name: "Yoke project",
  root: "/repo",
  createdAt: 1,
  leadWorkspaceId: "lead",
  objectives: [],
};
const hosts: HostInfo[] = [
  { id: "local", label: "Windows", type: "local", connected: true, taskChat: true },
  { id: "remote", label: "Build host", type: "remote", connected: false, taskChat: true },
];
const workspace = (id: string, extra: Partial<Workspace> = {}): Workspace => ({
  id,
  name: id,
  project: project.name,
  cwd: "/repo",
  hostId: "local",
  agents: [agent],
  messages: [],
  messagesLoaded: true,
  createdAt: Date.now(),
  ...extra,
});
const workspaces = [
  workspace("lead", {
    name: "实现会话",
    git: { branch: "feature/very-long-workspace-branch", behind: 0, ahead: 1, dirty: 2 },
    projectLink: { projectId: "p", role: "lead" },
  }),
  workspace("worker", {
    name: "Remote workspace",
    hostId: "remote",
    projectLink: { projectId: "p", role: "worker" },
  }),
  workspace("chat", { name: "临时讨论", cwd: "", project: "", task: true }),
  workspace("view", {
    name: "Only view",
    agents: [],
    view: { mode: "standalone", viewId: "dashboard" },
    projectLink: { projectId: "p", role: "worker" },
  }),
  workspace("launcher", {
    name: "Launcher workspace",
    view: { mode: "launcher", viewId: "dashboard" },
    projectLink: { projectId: "p", role: "worker" },
  }),
];

function boot(entries = workspaces, hash = "#/workspace/lead") {
  history.replaceState(null, "", hash);
  const view = render(<App />);
  const socket = FakeSocket.instances.at(-1)!;
  const receive = (frame: unknown) => act(() => socket.receive(frame));
  act(() => socket.open());
  receive({
    type: "init",
    workspaces: entries,
    projects: [project],
    hosts,
    config: {
      capabilities: { projectPlugins: true },
      presets: [],
      models: [],
      commands: [{ name: "compact", argumentHint: "", description: "Compact" }],
    },
  });
  return { ...view, socket, receive };
}

beforeEach(() => {
  localStorage.clear();
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const { pathname, searchParams: query } = new URL(String(url), "http://localhost/");
      const file = query.get("path");
      const body =
        pathname === "/api/diff"
          ? { files: [] }
          : file === "."
            ? {
                kind: "dir",
                path: "/repo",
                entries: [{ name: "test.ts", dir: false, size: 12 }],
                truncated: false,
              }
            : {
                kind: "text",
                path: "/repo/" + file,
                content: "const x = 2;\n",
                size: 13,
                truncated: false,
              };
      return Promise.resolve(Response.json(body));
    }),
  );
  mockOutbox();
});

afterEach(() => {
  setHideAgentCommands(false);
  vi.unstubAllGlobals();
});

const rail = () => within(screen.getByRole("navigation", { name: "Primary navigation" }));
const explorer = () => within(screen.getByRole("complementary", { name: "Explorer" }));
const chat = () => within(screen.getByRole("region", { name: "Chat" }));

it("uses one list for Open rows, the rail badge and project dots, with scoped temporary-chat fallbacks", () => {
  boot();
  const open = rail().getByRole("button", { name: "Open" });
  expect(open.textContent).toBe("1");
  expect(explorer().getByRole("button", { name: "Close 实现会话" })).toBeTruthy();
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  const projectGroup = explorer().getByText("Yoke project").closest("details")!;
  expect(projectGroup.open).toBe(false);
  fireEvent.click(explorer().getByText("Yoke project"));
  expect(projectGroup.open).toBe(true);
  expect(explorer().getAllByLabelText("Open")).toHaveLength(1);
  expect(explorer().getAllByText("feature/very-long-workspace-branch").length).toBeGreaterThan(0);
  fireEvent.click(explorer().getByRole("button", { name: /Remote workspace/ }));
  expect(explorer().getAllByLabelText("Open")).toHaveLength(2);
  expect(open.textContent).toBe("2");
  fireEvent.click(rail().getByRole("button", { name: "Chats" }));
  fireEvent.click(explorer().getByRole("button", { name: "临时讨论" }));
  expect(chat().getByRole("button", { name: "Move to project" }).textContent).toBe("");
  expect(chat().queryByRole("button", { name: "Board" })).toBeNull();
  fireEvent.click(rail().getByRole("button", { name: "Files" }));
  expect(rail().getByRole("button", { name: "Files", pressed: true }).dataset.unavailable).toBe(
    "true",
  );
  expect(explorer().getByText("No workspace")).toBeTruthy();
  fireEvent.click(explorer().getByRole("button", { name: "Browse projects" }));
  expect(explorer().getByText("Build host")).toBeTruthy();
  fireEvent.click(rail().getByRole("button", { name: "Open" }));
  fireEvent.click(explorer().getByRole("button", { name: "Close Remote workspace" }));
  expect(open.textContent).toBe("2");
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(explorer().getByText("Yoke project").closest("details")!.open).toBe(true);
  expect(explorer().getAllByLabelText("Open")).toHaveLength(1);
});

it("keeps Open compact, disambiguates names, and separates device actions from workspaces", () => {
  localStorage.setItem(
    "agent-team.openConversations",
    JSON.stringify(["lead", "worker", "second"]),
  );
  boot([
    workspaces[0],
    { ...workspaces[1], name: "Review", unread: 6 },
    { ...workspaces[0], id: "second", name: "Review" },
  ]);
  const current = explorer().getByRole("button", { name: "实现会话" });
  expect(current.title).toContain("Windows · feature/very-long-workspace-branch");
  expect(current.querySelector("small")).toBeNull();
  expect(explorer().getByRole("button", { name: /Review Windows/ })).toBeTruthy();
  const remote = explorer().getByRole("button", { name: /Review Build host/ });
  expect(within(remote).getByLabelText("6 unread").textContent).toBe("6");

  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  fireEvent.click(explorer().getByText("Yoke project"));
  expect(explorer().getAllByText("feature/very-long-workspace-branch")).toHaveLength(1);
  fireEvent.click(rail().getByRole("button", { name: "Devices" }));
  expect(explorer().queryByText("Review")).toBeNull();
  expect(explorer().getByRole("button", { name: "Browse device files" })).toBeTruthy();
});

it("opens only the selected device's browser preview and never takes control on watch", async () => {
  const { socket, receive } = boot();
  const list = socket.frames().find((frame) => frame.type === "surface_list");
  expect(list?.requestId).toBeTypeOf("string");
  receive({
    type: "surface_list",
    requestId: list!.requestId,
    surfaces: ["other", "local"].map((hostId) => ({
      hostId,
      id: "browser:default",
      kind: "browser",
      title: "Browser on " + hostId,
      width: 1280,
      height: 720,
      available: true,
      controlMode: "idle",
      geometryEpoch: 0,
    })),
  });
  fireEvent.click(rail().getByRole("button", { name: "Devices" }));
  const card = explorer().getByText("Windows").closest(".explorer-device-card")!;
  fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Open live screen" }));
  const stage = within(screen.getByRole("region", { name: "Content Stage" }));
  expect(stage.getByText("Browser on local")).toBeTruthy();
  expect(stage.queryByText("Browser on other")).toBeNull();
  const watches = () => socket.frames().filter((frame) => frame.type === "surface_watch");
  expect(watches()).toHaveLength(0);
  fireEvent.click(stage.getByRole("button", { name: "Open preview" }));
  const target = { hostId: "local", surfaceId: "browser:default" };
  await waitFor(() => expect(watches()).toContainEqual(expect.objectContaining(target)));
  expect(watches().every((frame) => frame.hostId === target.hostId)).toBe(true);
  fireEvent.click(stage.getByRole("button", { name: "Close preview" }));
  expect(socket.frames()).toContainEqual({ type: "surface_unwatch", ...target });
  expect(socket.frames().some((frame) => frame.type === "surface_lease_grant")).toBe(false);
});

it("opens real file previews from Quick open and keeps a conversation's direction across tab switches", async () => {
  const { unmount } = boot();
  fireEvent.keyDown(document.body, { ctrlKey: true, key: "k" });
  const palette = within(screen.getByRole("dialog", { name: "Quick open" }));
  expect(palette.getByRole("option", { name: /Swap panes.*Alt\+S/ })).toBeTruthy();
  expect(palette.getByRole("option", { name: /Remote workspace.*Offline/ }).dataset.offline).toBe(
    "true",
  );
  const input = palette.getByRole("combobox");
  fireEvent.change(input, { target: { value: "test.ts" } });
  fireEvent.click(await palette.findByRole("option", { name: /^test.ts/ }));
  const stage = within(screen.getByRole("region", { name: "Content Stage" }));
  expect(stage.getByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(await stage.findByRole("group", { name: "File source" })).toBeTruthy();
  expect(stage.getByRole("button", { name: "Wrap" })).toBeTruthy();
  fireEvent.click(stage.getByRole("button", { name: "Swap panes" }));
  expect(document.querySelector(".shell-panes")?.getAttribute("data-side")).toBe("left");
  fireEvent.click(chat().getByRole("button", { name: "Board" }));
  fireEvent.click(stage.getByRole("tab", { name: "test.ts" }));
  expect(document.querySelector(".shell-panes")?.getAttribute("data-side")).toBe("left");
  unmount();
  boot();
  expect(document.querySelector(".shell-panes")?.getAttribute("data-side")).toBe("left");
});

function pluginState(workspaceId: string) {
  const hash = "a".repeat(64);
  const now = Date.now();
  return {
    type: "plugin_state",
    workspaceId,
    summary: {
      hash,
      plugin: {
        id: "ops",
        version: "1",
        commands: [{ id: "status", silentToAgent: true }],
        probes: [],
        views: [{ id: "dashboard", title: "Operations", kind: "ui" }],
        triggerStates: [{ id: "nightly", type: "cron", enabled: true, running: 0 }],
      },
    },
    approvals: [
      {
        kind: "plugin_approval",
        id: "a16fee69-4bab-4aca-8a56-848d8d766a76",
        hash,
        state: "pending",
        createdAt: now,
        reasons: ["Review proposed change"],
        files: [],
      },
      {
        kind: "plugin_approval",
        id: "90b805b7-0cc4-443b-ac86-abe38ed06c05",
        hash,
        state: "approved",
        createdAt: now,
        reasons: ["Already approved"],
        files: [],
      },
    ],
    view: {
      id: "dashboard",
      hash,
      revision: 1,
      ui: { kind: "ui", tree: { id: "text", type: "markdown", text: "Live operations" } },
    },
  };
}

it("keeps launcher views in the stage and isolates pure views and Lead approvals", async () => {
  const { receive } = boot(workspaces, "#/workspace/launcher");
  receive(pluginState("launcher"));
  expect(screen.queryByText("Plugin approval")).toBeNull();
  expect(screen.queryByText("Triggers (1)")).toBeNull();
  expect(screen.queryByRole("region", { name: "Content Stage" })).toBeNull();
  const pluginButton = chat().getByRole("button", { name: "Open Operations in stage" });
  expect(pluginButton.textContent).toBe("");
  expect(chat().getByRole("button", { name: "Board" }).textContent).toBe("");
  fireEvent.click(pluginButton);
  expect(await screen.findByText("Live operations")).toBeTruthy();
  expect(chat().getByRole("textbox", { name: "Message" })).toBeTruthy();
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  fireEvent.click(explorer().getByText("Yoke project"));
  fireEvent.click(explorer().getByRole("button", { name: "Only view" }));
  receive(pluginState("view"));
  expect(screen.getByText("Live operations")).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Explorer" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("tablist", { name: "Stage tabs" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("complementary", { name: "Explorer" })).toBeTruthy();
  fireEvent.click(explorer().getByRole("button", { name: /实现会话/ }));
  receive(pluginState("lead"));
  expect(screen.getByText("Review proposed change")).toBeTruthy();
  expect(screen.getByText("Triggers (1)")).toBeTruthy();
  expect(screen.queryByText("Already approved")).toBeNull();
  const input = chat().getByRole("textbox", { name: "Message" });
  fireEvent.change(input, { target: { value: "/" } });
  expect(screen.getByRole("option", { name: /^\/compact/ })).toBeTruthy();
  act(() => setHideAgentCommands(true));
  expect(screen.getByRole("option", { name: /^\/status/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /^\/compact/ })).toBeNull();
});

it("shows ten command lines in a drawer and opens the complete result with its exit code", async () => {
  const lines = Array.from({ length: 16 }, (_, i) => `line ${i + 1}`).join("\n");
  const message: Message = {
    id: "reply",
    kind: "agent",
    agentId: "a",
    content: "已检查。",
    timestamp: Date.now(),
    status: "done",
    events: [
      { kind: "thinking", content: "先确认目录作用域。", durationMs: 800 },
      {
        kind: "tool_use",
        toolName: "Bash",
        content: "**Bash** `npm test`",
        durationMs: 3400,
        toolResult: lines + "\n(exit code 0)",
      },
    ],
  };
  boot([{ ...workspaces[0], messages: [message] }]);
  fireEvent.click(screen.getByRole("button", { name: /Worked for 4.2s/ }));
  fireEvent.click(screen.getByRole("button", { name: /Ran\s*npm test/ }));
  expect(screen.getByText("Showing 10 of 17 lines")).toBeTruthy();
  expect(screen.queryByText("line 16")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View all" }));
  const stage = within(screen.getByRole("region", { name: "Content Stage" }));
  expect(stage.getByRole("tab", { name: "Trace · npm" })).toBeTruthy();
  expect(stage.getByText("exit 0")).toBeTruthy();
  expect(await stage.findByText("line 16")).toBeTruthy();
  const summary = screen.getByRole("button", { name: /Worked for 4.2s/ });
  fireEvent.click(summary);
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole("button", { name: "View all" }));
  expect(stage.getAllByRole("tab")).toHaveLength(1);
  fireEvent.click(stage.getByRole("button", { name: "Close stage" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Content Stage" })).toBeNull());
});

it("renders inline PDFs with a new-tab action in the Content Stage file preview", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const { pathname, searchParams: query } = new URL(String(url), "http://localhost/");
      const file = query.get("path") ?? "";
      const body =
        pathname === "/api/diff"
          ? { files: [] }
          : file === "." || file === "/repo"
            ? {
                kind: "dir",
                path: "/repo",
                entries: [{ name: "report.pdf", dir: false, size: 8192 }],
                truncated: false,
              }
            : {
                kind: "binary",
                path: "/repo/report.pdf",
                size: 8192,
              };
      return Promise.resolve(Response.json(body));
    }),
  );
  boot();
  fireEvent.click(rail().getByRole("button", { name: "Files" }));
  fireEvent.click(await explorer().findByRole("button", { name: "report.pdf" }));
  const stageEl = screen.getByRole("region", { name: "Content Stage" });
  const stage = within(stageEl);
  await waitFor(() => {
    const frame = stageEl.querySelector("iframe.file-pdf-frame");
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute("title")).toBe("report.pdf");
    expect(frame!.getAttribute("src")).toBe("api/file/raw?ws=lead&path=%2Frepo%2Freport.pdf");
  });
  const openTab = stage.getByRole("link", { name: "Open PDF in new tab" });
  expect(openTab.getAttribute("href")).toBe("api/file/raw?ws=lead&path=%2Frepo%2Freport.pdf");
  expect(openTab.getAttribute("target")).toBe("_blank");
});

it("lists worktrees, switches active cwd and triggers git refresh from Explorer", () => {
  const { socket, receive } = boot();
  const sent = () => socket.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  fireEvent.click(rail().getByRole("button", { name: "Files" }));
  fireEvent.click(explorer().getByRole("button", { name: "Refresh files" }));
  expect(sent()).toContainEqual({
    type: "refresh_workspace_git",
    workspaceId: "lead",
  });

  fireEvent.click(explorer().getByRole("button", { name: "Switch working directory" }));
  expect(sent()).toContainEqual({
    type: "list_worktrees",
    workspaceId: "lead",
  });

  receive({
    type: "workspace_worktrees",
    workspaceId: "lead",
    cwd: "/repo",
    worktrees: [
      { path: "/repo", branch: "main", dirty: 0, ahead: 0, behind: 0, current: true },
      { path: "/worktrees/ui", branch: "ui/web", dirty: 3, ahead: 1, behind: 0, current: false },
    ],
  });

  const menu = within(explorer().getByRole("region", { name: "Working directories" }));
  fireEvent.click(menu.getByRole("button", { name: /ui\/web/ }));
  expect(sent()).toContainEqual({
    type: "set_workspace_cwd",
    workspaceId: "lead",
    path: "/worktrees/ui",
  });
});

it("keeps Explorer panel and collapse state when opening chat file links and switching workspaces", async () => {
  const message: Message = {
    id: "file-msg",
    kind: "agent",
    agentId: "a",
    content: "Check [test.ts](test.ts) first.",
    timestamp: Date.now(),
    status: "done",
  };
  boot([{ ...workspaces[0], messages: [message] }, ...workspaces.slice(1)]);
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  fireEvent.click(explorer().getByText("Yoke project"));

  fireEvent.click(chat().getByRole("button", { name: "test.ts" }));
  const stage = within(screen.getByRole("region", { name: "Content Stage" }));
  expect(await stage.findByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(explorer().getByRole("heading", { name: "Projects" })).toBeTruthy();
  expect(rail().getByRole("button", { name: "Projects" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(explorer().getByRole("button", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(explorer().getByRole("heading", { name: "Projects" })).toBeTruthy();
  expect(rail().getByRole("button", { name: "Projects" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(explorer().getByRole("button", { name: /实现会话/ }));
  fireEvent.click(explorer().getByRole("button", { name: "Hide Explorer" }));
  expect(screen.queryByRole("complementary", { name: "Explorer" })).toBeNull();
  fireEvent.click(chat().getByRole("button", { name: "test.ts" }));
  expect(screen.queryByRole("complementary", { name: "Explorer" })).toBeNull();

  fireEvent.keyDown(document.body, { ctrlKey: true, key: "k" });
  const palette = within(screen.getByRole("dialog", { name: "Quick open" }));
  fireEvent.click(palette.getByRole("option", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(screen.queryByRole("complementary", { name: "Explorer" })).toBeNull();
});

it("keeps deep links for directory panels working without hijacking file deep links or later switches", async () => {
  const first = boot(workspaces, "#/workspace/lead/files");
  expect(explorer().getByRole("heading", { name: "Files" })).toBeTruthy();
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  fireEvent.click(explorer().getByText("Yoke project"));
  fireEvent.click(explorer().getByRole("button", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(explorer().getByRole("heading", { name: "Projects" })).toBeTruthy();
  first.unmount();

  const second = boot(workspaces, "#/workspace/lead/changes");
  expect(explorer().getByRole("heading", { name: "Changes" })).toBeTruthy();
  second.unmount();

  boot(workspaces, "#/workspace/lead/files/test.ts");
  const stage = within(screen.getByRole("region", { name: "Content Stage" }));
  expect(await stage.findByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(explorer().getByRole("heading", { name: "Open" })).toBeTruthy();
});

it("collapses all Projects groups by default and persists Explorer group toggles across switches and reloads", () => {
  const secondProject: Project = {
    id: "p2",
    name: "Second project",
    root: "/repo-2",
    createdAt: 2,
    leadWorkspaceId: "",
    objectives: [],
  };
  const customWorkspaces: Workspace[] = [
    ...workspaces,
    workspace("arch", {
      name: "Archived worker",
      archivedAt: Date.now() - 1000,
      projectLink: { projectId: "p", role: "worker" },
    }),
    workspace("loose-ws", { name: "Loose workspace", project: "Other" }),
  ];
  const bootWithProjects = () => {
    history.replaceState(null, "", "#/workspace/lead");
    const view = render(<App />);
    const socket = FakeSocket.instances.at(-1)!;
    act(() => socket.open());
    act(() =>
      socket.receive({
        type: "init",
        workspaces: customWorkspaces,
        projects: [project, secondProject],
        hosts,
        config: {
          capabilities: { projectPlugins: true },
          presets: [],
          models: [],
          commands: [],
        },
      }),
    );
    return view;
  };
  const groupDetails = (label: string) =>
    explorer().getByText(label, { selector: "summary .explorer-label" }).closest("details")!;

  const first = bootWithProjects();
  expect(groupDetails("Yoke project").open).toBe(true);
  fireEvent.click(explorer().getByText("Yoke project"));
  expect(groupDetails("Yoke project").open).toBe(false);

  fireEvent.click(rail().getByRole("button", { name: "Chats" }));
  expect(groupDetails("Today").open).toBe(true);
  fireEvent.click(explorer().getByText("Today"));
  expect(groupDetails("Today").open).toBe(false);

  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(groupDetails("Yoke project").open).toBe(false);
  expect(groupDetails("Second project").open).toBe(false);
  expect(groupDetails("Archived").open).toBe(false);
  expect(groupDetails("Workspaces").open).toBe(false);

  fireEvent.click(explorer().getByText("Yoke project"));
  expect(groupDetails("Yoke project").open).toBe(true);
  expect(groupDetails("Second project").open).toBe(false);
  expect(groupDetails("Archived").open).toBe(false);
  expect(groupDetails("Workspaces").open).toBe(false);

  // Survives panel switches and opening another workspace
  fireEvent.click(rail().getByRole("button", { name: "Devices" }));
  fireEvent.click(rail().getByRole("button", { name: "Files" }));
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(groupDetails("Yoke project").open).toBe(true);
  expect(groupDetails("Second project").open).toBe(false);
  fireEvent.click(explorer().getByRole("button", { name: /Remote workspace/ }));
  expect(groupDetails("Yoke project").open).toBe(true);
  expect(groupDetails("Second project").open).toBe(false);

  // Survives full remount / reload via localStorage
  first.unmount();
  const second = bootWithProjects();
  expect(groupDetails("Yoke project").open).toBe(false);
  fireEvent.click(rail().getByRole("button", { name: "Chats" }));
  expect(groupDetails("Today").open).toBe(false);
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(groupDetails("Yoke project").open).toBe(true);
  expect(groupDetails("Second project").open).toBe(false);
  expect(groupDetails("Archived").open).toBe(false);
  expect(groupDetails("Workspaces").open).toBe(false);

  // Collapsing persists and never auto-re-expands
  fireEvent.click(explorer().getByText("Yoke project"));
  expect(groupDetails("Yoke project").open).toBe(false);
  fireEvent.click(rail().getByRole("button", { name: "Open" }));
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(groupDetails("Yoke project").open).toBe(false);
  second.unmount();

  const third = bootWithProjects();
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  expect(groupDetails("Yoke project").open).toBe(false);
  third.unmount();
});

it("adds conversations directly inside a project from ChatHeader, Open, and Projects without toggling collapse", () => {
  const taskProj: Project = {
    id: "tp",
    name: "Task project",
    root: "",
    hostId: "local",
    createdAt: 3,
    leadWorkspaceId: "tp-lead",
    objectives: [],
    taskProject: true,
  };
  const customWorkspaces: Workspace[] = [
    ...workspaces,
    workspace("tp-lead", {
      name: "Task project · lead",
      cwd: "",
      task: true,
      projectLink: { projectId: "tp", role: "lead" },
    }),
  ];
  history.replaceState(null, "", "#/workspace/lead");
  render(<App />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => socket.open());
  act(() =>
    socket.receive({
      type: "init",
      workspaces: customWorkspaces,
      projects: [project, taskProj],
      hosts: hosts.map((h) => ({ ...h, taskChat: true })),
      config: {
        capabilities: { projectPlugins: true },
        presets: [],
        models: [{ id: "claude-opus-5-5", label: "Claude Opus", backend: "claude" }],
        commands: [],
      },
    }),
  );

  // 1. ChatHeader "+" creates a workspace inside the active folder project with explicit projectId
  fireEvent.click(chat().getByRole("button", { name: "New conversation in Yoke project" }));
  const headerForm = screen.getByText("New workspace · Yoke project").closest("form")!;
  fireEvent.change(within(headerForm).getByLabelText("Name"), {
    target: { value: "Review" },
  });
  fireEvent.click(within(headerForm).getByRole("button", { name: "Create" }));
  expect(socket.frames().at(-1)).toMatchObject({
    type: "create_workspace",
    name: "Review",
    path: "/repo",
    hostId: "local",
    projectId: "p",
  });

  // 2. Open tab project group "+" opens dialog without collapsing the open group
  const openGroup = explorer()
    .getByText("Yoke project", { selector: "summary .explorer-label" })
    .closest("details")!;
  expect(openGroup.open).toBe(true);
  fireEvent.click(explorer().getByRole("button", { name: "New conversation in Yoke project" }));
  expect(openGroup.open).toBe(true);
  const openForm = screen.getByText("New workspace · Yoke project").closest("form")!;
  fireEvent.click(within(openForm).getByRole("button", { name: "Cancel" }));

  // 3. Projects tab project group "+" opens dialog without expanding the collapsed project
  fireEvent.click(rail().getByRole("button", { name: "Projects" }));
  const projGroup = explorer()
    .getByText("Yoke project", { selector: "summary .explorer-label" })
    .closest("details")!;
  expect(projGroup.open).toBe(false);
  fireEvent.click(explorer().getByRole("button", { name: "New conversation in Yoke project" }));
  expect(projGroup.open).toBe(false);
  const projForm = screen.getByText("New workspace · Yoke project").closest("form")!;
  fireEvent.click(within(projForm).getByRole("button", { name: "Cancel" }));

  // 4. Task project "+" opens TaskDialog scoped to that task project
  fireEvent.click(explorer().getByRole("button", { name: "New conversation in Task project" }));
  const taskDialog = within(screen.getByRole("dialog", { name: "New conversation" }));
  expect(taskDialog.getByText("New worker")).toBeTruthy();
  fireEvent.click(taskDialog.getByRole("button", { name: "Cancel" }));

  // 5. Projects header "+" opens New project dialog
  fireEvent.click(explorer().getByRole("button", { name: "New project" }));
  expect(screen.getByText("New project", { selector: ".dialog-title" })).toBeTruthy();
});
