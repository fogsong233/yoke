import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { setHideAgentCommands } from "../src/ui/commandPreference";
import type { HostInfo, Message, Project, Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";
import { mockOutbox } from "./ack-store";
import { permissionRequest, type PermissionsState } from "agent-team-wire/protocol/permissions";

// Full-app journeys query accessibility across multiple mounted panes in jsdom.
vi.setConfig({ testTimeout: 15_000 });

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

function boot(
  entries = workspaces,
  hash = "#/workspace/lead",
  permissions = false,
  projects = [project],
) {
  history.replaceState(null, "", hash);
  const view = render(<App />);
  const socket = FakeSocket.instances.at(-1)!;
  const receive = (frame: unknown) => act(() => socket.receive(frame));
  act(() => socket.open());
  receive({
    type: "init",
    workspaces: entries,
    projects,
    hosts,
    config: {
      capabilities: { projectPlugins: true, permissions },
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
          : file === "." || file === "/repo"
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
  vi.restoreAllMocks();
});

const tools = () => within(screen.getByRole("navigation", { name: "Primary navigation" }));
const dock = () => within(screen.getByRole("complementary", { name: "Navigation" }));
const chat = () => within(screen.getByRole("region", { name: "Chat" }));

function permissionsPanel(initial: Partial<PermissionsState> = {}, entries = workspaces) {
  const { socket, receive } = boot(entries, entries.length ? "#/workspace/lead" : "#/", true);
  const update = (changes: Partial<PermissionsState>) =>
    receive({
      type: "permissions_state",
      revision: 5,
      active: [],
      pending: [],
      rules: [],
      ...changes,
    } satisfies PermissionsState);
  expect(socket.frames()).toContainEqual({ type: "permissions_list" });
  update(initial);
  fireEvent.click(tools().getByRole("button", { name: /^Permissions/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Permissions" }));
  const click = (name: string) => fireEvent.click(dialog.getByRole("button", { name }));
  const select = (name: string, value: string) =>
    fireEvent.change(dialog.getByRole("combobox", { name }), { target: { value } });
  const last = () => permissionRequest.parse(socket.frames().at(-1));
  return { dialog, click, select, update, last, receive, socket };
}

const request = {
  id: "5e55a3da-02a3-48ab-a761-f78bed92b8e2",
  workspaceId: "worker",
  agentId: "a",
  agentName: "Architect",
  hostId: "local",
  action: "files" as const,
  target: "/repo/src",
  expiresAt: Date.now() + 45000,
};

it("manages approvals and revocations from Studio with no open session and drops stale grants offline", () => {
  const { socket, dialog, click, update, last } = permissionsPanel({ pending: [request] }, []);
  expect(tools().getByRole("button", { name: "Permissions · 1 pending" }).textContent).toBe("1");
  expect(dialog.getByText("/repo/src")).toBeTruthy();
  expect(dialog.getByText("Architect")).toBeTruthy();
  expect(dialog.getByText("Windows")).toBeTruthy();
  const active = { ...request, id: "51b2dc36-33ff-4c04-9328-53de2776591d" };
  for (const [name, decision] of [
    ["Allow once", "once"],
    ["Allow 15 min", "15m"],
    ["Deny", "deny"],
  ]) {
    const next = { ...request, id: crypto.randomUUID() };
    update({ pending: [next] });
    click(name);
    expect(last()).toEqual({ type: "permissions_decide", id: next.id, decision });
  }
  update({ active: [active] });
  expect(tools().getByRole("button", { name: "Permissions" }).textContent).toBe("");
  click("Revoke");
  expect(last()).toEqual({ type: "permissions_revoke", id: active.id });
  update({ pending: [request], active: [active] });
  click("Revoke all");
  expect(last()).toEqual({ type: "permissions_revoke", id: "all" });
  act(() => socket.drop());
  expect(dialog.getByText("Reconnect to manage permissions.")).toBeTruthy();
  expect(dialog.queryByText("Allow once")).toBeNull();
});

it("edits scoped policies with matching presets and never reuses a draft for another scope", () => {
  const { click, select, last, update, dialog } = permissionsPanel();
  click("Policies");
  click("Ask first");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 5,
    rule: {
      modes: {
        input: "ask",
        files: "ask",
        transfer: "ask",
        dispatch: "ask",
        message: "ask",
        history: "ask",
        project: "ask",
      },
    },
  });
  select("Scope", "Device");
  select("Target device", "remote");
  click("Read only");
  click("Save policy");
  const rule = {
    hostId: "remote",
    modes: {
      input: "deny",
      transfer: "deny",
      dispatch: "deny",
      message: "deny",
      project: "deny",
    } as const,
  };
  expect(last()).toEqual({ type: "permissions_set", revision: 5, rule });
  update({ revision: 6, rules: [rule] });
  click("Default");
  click("Remove policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 6,
    rule: { hostId: "remote", modes: {} },
  });
  select("Scope", "Project");
  select("Edit project boards", "ask");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 6,
    rule: { projectId: "p", modes: { project: "ask" } },
  });
  select("Scope", "Session");
  select("Session", "worker");
  select("Message other agents", "deny");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 6,
    rule: { workspaceId: "worker", modes: { message: "deny" } },
  });
  select("Scope", "Agent");
  select("Session", "worker");
  select("Target device", "local");
  click("Block all");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 6,
    rule: {
      workspaceId: "worker",
      agentId: "a",
      hostId: "local",
      modes: {
        view: "deny",
        input: "deny",
        files: "deny",
        transfer: "deny",
        dispatch: "deny",
        message: "deny",
        history: "deny",
        project: "deny",
      },
    },
  });
  update({ revision: 7 });
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Save policy" }).disabled).toBe(
    true,
  );
  click("Reload");
  expect(
    dialog.getByRole<HTMLSelectElement>("combobox", { name: "Message other agents" }).value,
  ).toBe("default");
});

it("inspects the requesting agent and keeps a failed save visible when the center sends fresh state", () => {
  const { dialog, click, select, last, receive, update } = permissionsPanel({ pending: [request] });
  click("Agent policy");
  select("Search files and list folders", "ask");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 5,
    rule: {
      workspaceId: "worker",
      agentId: "a",
      hostId: "local",
      modes: { files: "ask" },
    },
  });
  receive({ type: "permissions_error", message: "Storage unavailable" });
  update({});
  expect(dialog.getByRole("alert").textContent).toBe("Storage unavailable");
  click("Refresh permissions");
  expect(last()).toEqual({ type: "permissions_list" });
});

it("distinguishes duplicate agent names and explains inherited restrictions while reviewing approvals", () => {
  const entries = [
    workspace("lead", {
      agents: [agent, { ...agent, id: "second" }],
      projectLink: { projectId: "p", role: "lead" },
    }),
  ];
  const { dialog, click, select, last } = permissionsPanel(
    {
      rules: [
        { modes: { files: "ask" } },
        { projectId: "p", modes: { transfer: "deny" } },
        { hostId: "remote", modes: { dispatch: "deny" } },
      ],
    },
    entries,
  );
  click("Policies");
  select("Scope", "Agent");
  expect(dialog.getByRole("option", { name: "Architect (second)" })).toBeTruthy();
  select("Agent", "second");
  select("Target device", "remote");
  expect(dialog.getByText("Approval required by Global")).toBeTruthy();
  expect(dialog.getByText("Blocked by Project · Yoke project")).toBeTruthy();
  expect(dialog.getByText("Blocked by Device · Build host")).toBeTruthy();
  select("Message other agents", "ask");
  click("Access");
  click("Policies");
  click("Save policy");
  expect(last()).toEqual({
    type: "permissions_set",
    revision: 5,
    rule: { workspaceId: "lead", agentId: "second", hostId: "remote", modes: { message: "ask" } },
  });
});

it("keeps the permission shield in the narrow toolbar and sends no permission frame to older centers", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(width < 900px)",
    media: query,
  }));
  const { socket } = boot();
  fireEvent.click(tools().getByRole("button", { name: "Permissions" }));
  expect(screen.getByRole("dialog", { name: "Permissions" }).textContent).toContain(
    "unavailable for this connection",
  );
  expect(socket.frames().some((item) => item.type === "permissions_list")).toBe(false);
});

const switcher = () => screen.getByRole("button", { name: "Switch project" });
const sessions = () => within(dock().getByRole("region", { name: "Sessions" }));
const choose = (name: string) => {
  fireEvent.click(switcher());
  fireEvent.click(dock().getByRole("button", { name }));
};
it("switches projects without moving the merged panel, losing tabs, or borrowing another draft", () => {
  boot();
  choose("Temporary chats");
  fireEvent.click(dock().getByRole("button", { name: "Sessions panel actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Merge as tabs" }));
  choose("Yoke project");
  expect(dock().getByRole("button", { name: "Sessions", expanded: true })).toBeTruthy();
  const input = () => chat().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(input(), { target: { value: "local draft" } });
  fireEvent.click(sessions().getByRole("button", { name: /Remote workspace/ }));
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(input().value).toBe("");
  fireEvent.change(input(), { target: { value: "remote draft" } });
  fireEvent.click(dock().getByRole("button", { name: "Sessions panel actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Merge as tabs" }));
  choose("Temporary chats");
  expect(dock().getByRole("button", { name: "Sessions", pressed: true })).toBeTruthy();
  expect(input().value).toBe("");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Move to project" })).toBeTruthy();
  expect(tools().queryByRole("button", { name: "Board" })).toBeNull();
  fireEvent.click(dock().getByRole("button", { name: "Files" }));
  expect(dock().getByText("This chat has no working directory.")).toBeTruthy();
  choose("Yoke project");
  expect(dock().getByRole("button", { name: "Files", pressed: true })).toBeTruthy();
  expect(input().value).toBe("remote draft");
  fireEvent.click(screen.getByRole("tab", { name: "实现会话" }));
  expect(input().value).toBe("local draft");
});

it("leaves the last chat closed on project return until Sessions explicitly opens it", async () => {
  boot();
  fireEvent.click(await dock().findByText("test.ts"));
  fireEvent.click(screen.getByRole("button", { name: "Close tab 实现会话" }));
  choose("Temporary chats");
  choose("Yoke project");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Chat" })).toBeNull();
  fireEvent.click(sessions().getByRole("button", { name: /实现会话/ }));
  expect(screen.getByRole("tab", { name: "实现会话", selected: true })).toBeTruthy();
});

it.each([
  ["file", "compact"],
  ["diff", "compact"],
  ["file", "narrowed"],
  ["diff", "narrowed"],
  ["file", "maximized"],
  ["diff", "maximized"],
  ["file", "project"],
  ["diff", "project"],
] as const)(
  "rechecks a %s after switching %s tabs with unchanged Git status",
  async (kind, journey) => {
    const compact = journey === "compact";
    vi.stubGlobal("innerWidth", compact ? 580 : 1280);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: compact && query === "(width < 900px)",
      media: query,
    }));
    const original = fetch;
    const path = "test.ts";
    const change = { path, status: "modified", added: 1, removed: 0 };
    const body = (text: string) =>
      kind === "file"
        ? { kind: "text", content: text, path, size: 6, truncated: false }
        : { path, diff: `@@ -0,0 +1 @@\n+${text}`, binary: false, truncated: false };
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const read = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json(body("before")))
      .mockReturnValue(pending);
    vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url, location.href);
      if (pathname === "/api/diff")
        return Promise.resolve(
          Response.json({
            files: [change],
            top: "/repo",
            against: "HEAD",
            truncated: false,
          }),
        );
      const target = searchParams.get("path");
      return target === path || target === "/repo/test.ts" ? read() : original(url, options);
    });
    const lead = { ...workspaces[0], git: { ...workspaces[0].git!, dirty: 1 } };
    const other = {
      ...project,
      id: "p2",
      name: "Other project",
      root: "/other",
      leadWorkspaceId: "other",
    };
    const second = workspace("other", {
      cwd: other.root,
      project: other.name,
      projectLink: { projectId: other.id, role: "lead" },
    });
    const { container } = boot([lead, second], "#/workspace/lead", false, [project, other]);
    if (compact) fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const sidebar = compact ? within(screen.getByRole("dialog", { name: "Navigation" })) : dock();
    if (kind === "diff") fireEvent.click(sidebar.getByRole("button", { name: "Show Changes" }));
    fireEvent.click(await sidebar.findByText(path));
    const reader = () => container.querySelector(kind === "file" ? ".code-view" : ".diff-view");
    const quote = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Ask in chat" });
    await waitFor(() => expect(reader()?.textContent).toContain("before"));
    fireEvent.click(reader()!.querySelector(kind === "file" ? ".code-gutter" : ".diff-add")!, {
      clientY: 1,
    });
    expect(quote()!.disabled).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    if (journey === "narrowed" || journey === "maximized") {
      expect(screen.getAllByRole("tablist")).toHaveLength(2);
      const chat = screen.getByRole("tab", { name: "实现会话" });
      fireEvent.click(chat);
      expect(reader()).toBeTruthy();
      if (journey === "narrowed") {
        vi.stubGlobal("innerWidth", 580);
        fireEvent.resize(window);
        expect(screen.getAllByRole("tablist")).toHaveLength(1);
        expect(reader()).toBeNull();
        fireEvent.click(screen.getByRole("tab", { name: path }));
      } else {
        fireEvent.doubleClick(chat);
        expect(reader()).toBeNull();
        fireEvent.click(await sidebar.findByText(path));
      }
    } else if (compact) {
      expect(container.querySelector(".studio-canvas")?.getAttribute("data-compact")).toBe("true");
      expect(screen.getAllByRole("tablist")).toHaveLength(1);
      expect(screen.getAllByRole("tab")).toHaveLength(2);
      const group = reader()!.closest(".canvas-group")!.getAttribute("aria-label");
      fireEvent.click(screen.getByRole("tab", { name: "实现会话" }));
      expect(reader()).toBeNull();
      expect(container.querySelector(".canvas-group")!.getAttribute("aria-label")).not.toBe(group);
      fireEvent.click(screen.getByRole("tab", { name: path }));
    } else {
      choose(other.name);
      expect(reader()).toBeNull();
      choose("Yoke project");
    }
    expect(read).toHaveBeenCalledTimes(2);
    const cached = reader();
    expect(cached?.textContent).toContain("before");
    expect(quote()!.disabled).toBe(true);
    fireEvent.click(quote()!);
    await act(async () => {
      complete(Response.json(body("after!")));
      await pending;
    });
    expect(reader()).toBe(cached);
    expect(reader()?.textContent).toContain("after!");
    expect(quote()).toBeNull();
  },
);

it("keeps a file's scroll, quote and loaded content through maximize, narrow and follow", async () => {
  const original = fetch;
  const file = vi.fn(() => {
    const content = "0123456789".repeat(110).concat("\n").repeat(120);
    return Promise.resolve(
      Response.json({
        kind: "text",
        path: "/repo/test.ts",
        content,
        size: content.length,
        truncated: false,
      }),
    );
  });
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
    const path = new URL(url, location.href).searchParams.get("path");
    return path === "test.ts" || path === "/repo/test.ts" ? file() : original(url, options);
  });
  const { container } = boot();
  fireEvent.click(await dock().findByText("test.ts"));
  await screen.findByRole("group", { name: "File source" });
  const scroller = () => container.querySelector<HTMLElement>(".code-view")!;
  fireEvent.click(scroller().querySelector(".code-gutter")!, { clientY: 20 });
  scroller().scrollTop = 512;
  scroller().scrollLeft = 33;
  const restored = () => {
    expect(scroller().scrollTop).toBe(512);
    expect(scroller().scrollLeft).toBe(33);
    expect(screen.getByText("L2")).toBeTruthy();
    expect(file).toHaveBeenCalledTimes(1);
  };
  restored();
  fireEvent.doubleClick(screen.getByRole("tab", { name: "实现会话" }));
  expect(scroller()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Restore groups" }));
  restored();
  vi.stubGlobal("innerWidth", 640);
  fireEvent.resize(window);
  expect(scroller()).toBeNull();
  vi.stubGlobal("innerWidth", 1280);
  fireEvent.resize(window);
  restored();
  fireEvent.click(screen.getByRole("button", { name: "Follow Architect · 实现会话" }));
  expect(scroller()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
  restored();
  fireEvent.click(screen.getByRole("button", { name: "Close tab test.ts" }));
  fireEvent.click(await dock().findByText("test.ts"));
  await screen.findByRole("group", { name: "File source" });
  expect(scroller().scrollTop).toBe(0);
  expect(screen.queryByText("L2")).toBeNull();
  expect(file).toHaveBeenCalledTimes(2);
});

it("restores a project's focused file but reveals a specific chat requested from another project", async () => {
  boot();
  fireEvent.click(sessions().getByRole("button", { name: /Remote workspace/ }));
  fireEvent.click(screen.getByRole("tab", { name: "实现会话" }));
  fireEvent.click(await dock().findByText("test.ts"));
  const file = () => screen.getByRole("tab", { name: "test.ts", selected: true });
  fireEvent.doubleClick(file());
  expect(screen.queryByRole("region", { name: "Chat" })).toBeNull();
  choose("Temporary chats");
  choose("Yoke project");
  expect(file()).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Chat" })).toBeNull();

  choose("Temporary chats");
  fireEvent.click(tools().getByRole("button", { name: "Quick open" }));
  fireEvent.click(screen.getByRole("option", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(screen.getByRole("tab", { name: "Remote workspace", selected: true })).toBeTruthy();
  expect(chat().getByRole("textbox", { name: "Message" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restore groups" }));
  expect(file()).toBeTruthy();
  expect(screen.getAllByRole("tab", { name: "Remote workspace" })).toHaveLength(1);
});

async function readReceipts(socket: FakeSocket) {
  await act(async () => {
    await Promise.resolve();
  });
  return socket.frames().filter((frame) => frame.type === "mark_seen");
}

it("only acknowledges messages while the active transcript is visible in an attended window", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { receive, socket } = boot();
  const clear = () => receive({ type: "workspace_seen", workspaceId: "lead" });
  const reply = (id: string) =>
    receive({
      type: "new_message",
      workspaceId: "lead",
      message: { id, kind: "agent", agentId: "a", content: id, timestamp: 1, status: "done" },
    });
  expect(await readReceipts(socket)).toHaveLength(1);
  fireEvent.click(await dock().findByText("test.ts"));
  reply("visible next to a file");
  expect(await readReceipts(socket)).toHaveLength(2);
  clear();
  fireEvent.doubleClick(screen.getByRole("tab", { name: "test.ts" }));
  reply("behind a maximized file");
  expect(await readReceipts(socket)).toHaveLength(2);
  focus.mockReturnValue(false);
  fireEvent(window, new Event("blur"));
  fireEvent.click(screen.getByRole("button", { name: "Restore groups" }));
  expect(await readReceipts(socket)).toHaveLength(2);
  focus.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  expect(await readReceipts(socket)).toHaveLength(3);
  clear();
  vi.stubGlobal("innerWidth", 520);
  fireEvent.resize(window);
  reply("behind a compact file");
  expect(await readReceipts(socket)).toHaveLength(3);
  fireEvent.click(screen.getByRole("tab", { name: "实现会话" }));
  expect(await readReceipts(socket)).toHaveLength(4);
  clear();
  fireEvent.click(screen.getByRole("button", { name: "Close tab 实现会话" }));
  reply("after closing the chat");
  expect(await readReceipts(socket)).toHaveLength(4);
  expect(sessions().getByLabelText("1 unread")).toBeTruthy();
});

it("acknowledges only the active chat when two conversations are visible", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { receive, socket } = boot();
  fireEvent.click(sessions().getByRole("button", { name: /Remote workspace/ }));
  fireEvent.click(screen.getByRole("button", { name: "Split right" }));
  expect(screen.getAllByRole("region", { name: "Chat" })).toHaveLength(2);
  const before = (await readReceipts(socket)).length;
  for (const ws of workspaces.slice(0, 2))
    receive({ type: "workspace_updated", workspace: { ...ws, unread: 1 } });
  expect((await readReceipts(socket)).slice(before)).toEqual([
    { type: "mark_seen", workspaceId: "worker" },
  ]);
  fireEvent.click(screen.getByRole("tab", { name: "实现会话" }));
  expect((await readReceipts(socket)).at(-1)).toEqual({ type: "mark_seen", workspaceId: "lead" });
});

it("does not acknowledge a chat while opening a maximized file link", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { socket } = boot(workspaces, "#/workspace/lead/files/test.ts?max=1");
  expect(screen.queryByRole("region", { name: "Chat" })).toBeNull();
  expect(await readReceipts(socket)).toHaveLength(0);
});

it("disambiguates identical session names while showing unread activity and device actions separately", () => {
  boot([
    workspaces[0],
    { ...workspaces[1], name: "Review", unread: 6 },
    { ...workspaces[0], id: "second", name: "Review" },
  ]);
  expect(sessions().getByRole("button", { name: /实现会话/ }).title).toContain(
    "feature/very-long-workspace-branch",
  );
  expect(sessions().getByRole("button", { name: /Review\s*Windows/ })).toBeTruthy();
  const remote = sessions().getByRole("button", { name: /Review\s*Build host/ });
  expect(within(remote).getByLabelText("6 unread")).toBeTruthy();
  fireEvent.click(tools().getByRole("button", { name: "Devices" }));
  expect(screen.getByRole("tab", { name: "Device files" })).toBeTruthy();
  expect(sessions().getByRole("button", { name: /Review\s*Windows/ })).toBeTruthy();
});
it.each([30, 34])(
  "keeps a stable %dpx slot and isolates perspective gestures while buttons animate",
  (width) => {
    boot();
    const bar = screen.getByRole("group", { name: "Perspective" });
    const workspace = within(bar).getByRole("button", { name: "Workspace" });
    const actor = within(bar).getByRole("button", { name: "Follow Architect · 实现会话" });
    bar.style.setProperty("--perspective-slot", `${width}px`);
    vi.spyOn(actor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 87, 32));
    fireEvent.pointerDown(workspace, { pointerId: 6, button: 0, clientX: 100 });
    fireEvent.pointerMove(bar, { pointerId: 7, buttons: 1, clientX: 140 });
    expect(actor.getAttribute("aria-pressed")).toBe("false");
    fireEvent.pointerCancel(bar, { pointerId: 7 });
    fireEvent.pointerUp(bar, { pointerId: 7 });
    fireEvent.pointerMove(bar, { pointerId: 6, buttons: 1, clientX: 116 });
    expect(actor.getAttribute("aria-pressed")).toBe(width === 30 ? "true" : "false");
    fireEvent.pointerMove(bar, { pointerId: 6, buttons: 1, clientX: 118 });
    fireEvent.pointerUp(bar, { pointerId: 6 });
    fireEvent.click(workspace, { detail: 1 });
    expect(screen.getByRole("button", { name: "Pause following" })).toBeTruthy();
    fireEvent.pointerMove(bar, { pointerId: 6, buttons: 1, clientX: 50 });
    fireEvent.pointerUp(bar, { pointerId: 6 });
    expect(actor.getAttribute("aria-pressed")).toBe("true");
    vi.spyOn(workspace, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 97, 32));
    fireEvent.pointerDown(actor, { pointerId: 8, button: 0, clientX: 100 });
    fireEvent.pointerMove(bar, { pointerId: 8, buttons: 1, clientX: 82 });
    expect(workspace.getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerCancel(bar, { pointerId: 8 });
    fireEvent.pointerUp(bar, { pointerId: 8 });
    expect(actor.getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(workspace, { pointerId: 9, button: 0, clientX: 100 });
    fireEvent.pointerUp(bar, { pointerId: 9 });
    fireEvent.click(workspace, { detail: 1 });
    expect(workspace.getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(workspace, { pointerId: 10, button: 0, clientX: 100 });
    act(() => {
      fireEvent.pointerMove(bar, { pointerId: 10, buttons: 1, clientX: 130 });
      fireEvent.pointerUp(bar, { pointerId: 10, clientX: 130 });
    });
    expect(actor.getAttribute("aria-pressed")).toBe("true");
  },
);

it("follows a scoped controller ahead of a tool and never auto-watches on a perspective switch", async () => {
  const { socket, receive } = boot([
    {
      ...workspaces[0],
      messages: [
        {
          id: "m",
          kind: "agent",
          timestamp: 2,
          status: "done",
          content: "",
          agentId: "a",
          events: [
            {
              kind: "tool_use",
              toolUseId: "edit",
              toolName: "Read",
              toolInput: { tool: "Read", file_path: "test.ts" },
              content: "unrelated prose",
            },
          ],
        },
      ],
    },
    workspaces[1],
  ]);
  const request = socket.frames().find((frame) => frame.type === "surface_list")!;
  const screenInfo = {
    hostId: "local",
    id: "browser",
    kind: "browser",
    title: "dev",
    width: 900,
    height: 700,
    available: true,
    geometryEpoch: 1,
    controlMode: "ai",
  };
  receive({
    type: "surface_list",
    requestId: request.requestId,
    surfaces: [
      { ...screenInfo, controller: { workspaceId: "worker", agentId: "a", runId: "one" } },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Follow Architect · 实现会话" }));
  expect(await screen.findByRole("tab", { name: "test.ts" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pause following" }));
  receive({
    type: "surface_state",
    surface: { ...screenInfo, controller: { workspaceId: "lead", agentId: "a", runId: "two" } },
  });
  expect(screen.queryByRole("tab", { name: "dev · Live Screen" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resume following" }));
  expect(screen.getByRole("tab", { name: "dev · Live Screen", selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep in workspace" }));
  expect(screen.getByRole("button", { name: "Workspace", pressed: true })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "dev · Live Screen", selected: true })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "test.ts" })).toBeNull();
  expect(
    socket
      .frames()
      .some((frame) => frame.type === "surface_watch" || frame.type === "surface_lease_grant"),
  ).toBe(false);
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
  fireEvent.click(dock().getByRole("button", { name: "Browser on local" }));
  const stage = within(screen.getByRole("main"));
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

it("opens real file previews from Quick open and keeps the project split across tab switches", async () => {
  const { unmount } = boot();
  fireEvent.keyDown(document.body, { ctrlKey: true, key: "k" });
  const palette = within(screen.getByRole("dialog", { name: "Quick open" }));
  expect(palette.getByRole("option", { name: /Show Files/ })).toBeTruthy();
  expect(palette.getByRole("option", { name: /Remote workspace.*Offline/ }).dataset.offline).toBe(
    "true",
  );
  const input = palette.getByRole("combobox");
  fireEvent.change(input, { target: { value: "test.ts" } });
  fireEvent.click(await palette.findByRole("option", { name: /^test.ts/ }));
  const stage = within(screen.getByRole("main"));
  expect(stage.getByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(await stage.findByRole("group", { name: "File source" })).toBeTruthy();
  expect(stage.getByRole("button", { name: "Wrap" })).toBeTruthy();
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  fireEvent.click(tools().getByRole("button", { name: "Board" }));
  fireEvent.click(stage.getByRole("tab", { name: "test.ts" }));
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  unmount();
  boot();
  expect(screen.getByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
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

it("keeps launcher views in their own tab and isolates pure views and Lead approvals", async () => {
  const { receive } = boot(workspaces, "#/workspace/launcher");
  receive(pluginState("launcher"));
  expect(screen.queryByText("Plugin approval")).toBeNull();
  expect(screen.queryByText("Triggers (1)")).toBeNull();
  expect(screen.queryByRole("tab", { name: "Operations" })).toBeNull();
  const pluginButton = screen.getByRole("button", { name: "Open Operations" });
  expect(pluginButton.textContent).toBe("");
  expect(tools().getByRole("button", { name: "Board" }).textContent).toBe("");
  fireEvent.click(pluginButton);
  expect(await screen.findByText("Live operations")).toBeTruthy();
  expect(chat().getByRole("textbox", { name: "Message" })).toBeTruthy();
  fireEvent.click(sessions().getByRole("button", { name: /Only view/ }));
  receive(pluginState("view"));
  expect(screen.getByText("Live operations")).toBeTruthy();
  expect(dock().getByRole("button", { name: "Sessions" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Launcher workspace" })).toBeTruthy();
  fireEvent.click(sessions().getByRole("button", { name: /实现会话/ }));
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
  const stage = within(screen.getByRole("main"));
  expect(stage.getByRole("tab", { name: "Trace · npm" })).toBeTruthy();
  const trace = within(stage.getByRole("tabpanel", { name: "Trace · npm" }));
  expect(trace.getByText("exit 0")).toBeTruthy();
  expect(await trace.findByText("line 16")).toBeTruthy();
  const summary = screen.getByRole("button", { name: /Worked for 4.2s/ });
  fireEvent.click(summary);
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole("button", { name: "View all" }));
  expect(stage.getAllByRole("tab", { name: "Trace · npm" })).toHaveLength(1);
  fireEvent.click(stage.getByRole("button", { name: "Close tab Trace · npm" }));
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Trace · npm" })).toBeNull());
});

it("renders inline PDFs with a new-tab action in the file preview group", async () => {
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
  fireEvent.click(await dock().findByRole("button", { name: "report.pdf" }));
  const stageEl = screen.getByRole("main");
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

it("lists worktrees, switches active cwd and triggers git refresh from Files", () => {
  const { socket, receive } = boot();
  const sent = () => socket.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  fireEvent.click(dock().getByRole("button", { name: "Refresh files" }));
  expect(sent()).toContainEqual({
    type: "refresh_workspace_git",
    workspaceId: "lead",
  });

  const local = within(dock().getByRole("region", { name: "Windows" }));
  fireEvent.click(local.getByRole("button", { name: "Switch working directory" }));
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

  const menu = within(dock().getByRole("region", { name: "Working directories" }));
  fireEvent.click(menu.getByRole("button", { name: /ui\/web/ }));
  expect(sent()).toContainEqual({
    type: "set_workspace_cwd",
    workspaceId: "lead",
    path: "/worktrees/ui",
  });
});

it("keeps the selected panel and collapse state when opening chat file links and switching workspaces", async () => {
  const message: Message = {
    id: "file-msg",
    kind: "agent",
    agentId: "a",
    content: "Check [test.ts](test.ts) first.",
    timestamp: Date.now(),
    status: "done",
  };
  boot([{ ...workspaces[0], messages: [message] }, ...workspaces.slice(1)]);

  fireEvent.click(dock().getByRole("button", { name: "Show Changes" }));
  fireEvent.click(chat().getByRole("button", { name: "test.ts" }));
  expect(await screen.findByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(dock().getByRole("button", { name: "Changes" })).toBeTruthy();
  fireEvent.click(sessions().getByRole("button", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(dock().getByRole("button", { name: "Changes" })).toBeTruthy();
  fireEvent.click(sessions().getByRole("button", { name: /实现会话/ }));
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(screen.queryByRole("complementary", { name: "Navigation" })).toBeNull();
  fireEvent.click(chat().getByRole("button", { name: "test.ts" }));
  expect(screen.queryByRole("complementary", { name: "Navigation" })).toBeNull();

  fireEvent.keyDown(document.body, { ctrlKey: true, key: "k" });
  const palette = within(screen.getByRole("dialog", { name: "Quick open" }));
  fireEvent.click(palette.getByRole("option", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(screen.queryByRole("complementary", { name: "Navigation" })).toBeNull();
});

it("keeps deep links for directory panels working without hijacking file deep links or later switches", async () => {
  const first = boot(workspaces, "#/workspace/lead/files");
  expect(dock().getByRole("button", { name: "Files" })).toBeTruthy();
  fireEvent.click(sessions().getByRole("button", { name: /Remote workspace/ }));
  expect(location.hash).toBe("#/workspace/worker");
  expect(dock().getByRole("button", { name: "Files" })).toBeTruthy();
  first.unmount();

  const second = boot(workspaces, "#/workspace/lead/changes");
  expect(dock().getByRole("button", { name: "Changes" })).toBeTruthy();
  second.unmount();

  boot(workspaces, "#/workspace/lead/files/test.ts");
  const stage = within(screen.getByRole("main"));
  expect(await stage.findByRole("tab", { name: "test.ts", selected: true })).toBeTruthy();
  expect(dock().getByRole("button", { name: "Files" })).toBeTruthy();
});

it("keeps panel collapse per project across navigation and reload and restores pinned search results", () => {
  const first = boot();
  fireEvent.click(dock().getByRole("button", { name: "Sessions" }));
  choose("Temporary chats");
  expect(dock().getByRole("button", { name: "Sessions", expanded: true })).toBeTruthy();
  fireEvent.click(switcher());
  fireEvent.change(dock().getByRole("searchbox"), { target: { value: "yoke" } });
  fireEvent.click(dock().getByRole("button", { name: "Pin Yoke project" }));
  fireEvent.click(dock().getByRole("button", { name: "Yoke project" }));
  expect(dock().getByRole("button", { name: "Sessions", expanded: false })).toBeTruthy();
  first.unmount();
  boot();
  expect(dock().getByRole("button", { name: "Sessions", expanded: false })).toBeTruthy();
  fireEvent.click(switcher());
  expect(dock().getByRole("button", { name: "Unpin Yoke project" })).toBeTruthy();
});

it("adds conversations from Sessions and the project index without leaving the current project", () => {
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

  fireEvent.click(sessions().getByRole("button", { name: "New conversation in Yoke project" }));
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

  fireEvent.click(switcher());
  fireEvent.click(dock().getByRole("button", { name: "New conversation in Yoke project" }));
  expect(location.hash).not.toContain("tp-lead");
  const projForm = screen.getByText("New workspace · Yoke project").closest("form")!;
  fireEvent.click(within(projForm).getByRole("button", { name: "Cancel" }));

  fireEvent.click(dock().getByRole("button", { name: "New conversation in Task project" }));
  const taskDialog = within(screen.getByRole("dialog", { name: "New conversation" }));
  expect(taskDialog.getByText("New worker")).toBeTruthy();
  fireEvent.click(taskDialog.getByRole("button", { name: "Cancel" }));

  fireEvent.click(dock().getByRole("button", { name: "New project" }));
  expect(screen.getByText("New project", { selector: ".dialog-title" })).toBeTruthy();
});

it("reconciles both visible conversations once per reconnect without flashing the cached split", async () => {
  const pane = (owner: string, focused: boolean) => ({
    kind: "group",
    focused,
    tabs: [{ content: { kind: "chat", owner }, active: true }],
  });
  localStorage.setItem(
    "agent-team.studio.layouts",
    JSON.stringify([
      {
        scope: JSON.stringify(["project", "p"]),
        maximized: false,
        root: {
          kind: "split",
          axis: "x",
          ratio: 0.5,
          a: pane("lead", true),
          b: pane("worker", false),
        },
      },
    ]),
  );
  const cached: Message = {
    id: "old",
    kind: "agent",
    agentId: "a",
    content: "Cached secondary",
    status: "done",
    timestamp: 1,
  };
  const entries = [workspaces[0], { ...workspaces[1], hostId: "local", messages: [cached] }];
  const { socket } = boot(entries);
  const requests = (client: FakeSocket) =>
    client
      .frames()
      .filter((f) => f.type === "load_messages")
      .map((f) => f.workspaceId)
      .sort();
  expect(await screen.findByText(cached.content)).toBeTruthy();
  expect(requests(socket)).toEqual(["lead", "worker"]);
  act(() => socket.drop());
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(FakeSocket.instances).toHaveLength(2), { timeout: 4000 });
  const second = FakeSocket.instances[1];
  act(() => second.open());
  act(() =>
    second.receive({
      type: "init",
      projects: [project],
      hosts,
      config: { presets: [], models: [], commands: [] },
      workspaces: entries.map((ws) => ({
        ...ws,
        messages: [],
        messagesLoaded: false,
        unread: ws.id === "worker" ? 1 : 0,
      })),
    }),
  );
  expect(screen.getByText(cached.content)).toBeTruthy();
  expect(requests(second)).toEqual(["lead", "worker"]);
  act(() =>
    second.receive({
      type: "workspace_messages",
      workspaceId: "worker",
      hasMore: false,
      messages: [cached, { ...cached, id: "new", content: "Arrived during outage", timestamp: 2 }],
    }),
  );
  expect(await screen.findByText("Arrived during outage")).toBeTruthy();
  expect(requests(second)).toEqual(["lead", "worker"]);
});
