import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThemeProps } from "../src/appearance";
import { BRAND_NAME } from "../src/core/brand";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import { NavigationContext, useNavigation } from "../src/core/navigation";
import { recordTransfer } from "../src/state/peerStatus";
import {
  useServer,
  type AgentInfo,
  type HostInfo,
  type ModelOption,
  type Project,
  type Workspace,
} from "../src/state/useServer";
import { ActivityBar, type SidebarView } from "../src/themes/workbench/ActivityBar";
import { CommandPalette } from "../src/themes/workbench/CommandPalette";
import { Shell } from "../src/themes/workbench/Shell";
import { Sidebar, usePrimarySidebar } from "../src/themes/workbench/Sidebar";
import { StartStage, WorkspaceDialogs } from "../src/themes/workbench/StartStage";
import { StatusBar } from "../src/themes/workbench/StatusBar";
import { Titlebar } from "../src/themes/workbench/Titlebar";
import streamCss from "../src/themes/workbench/stream.css?raw";
import tokens from "../src/themes/workbench/tokens.css?raw";
import css from "../src/themes/workbench/workbench.css?raw";
import { FakeSocket } from "./fakeSocket";

const models: ModelOption[] = [
  { id: "claude-opus", label: "Opus", backend: "claude" },
  { id: "gpt-sol", label: "GPT Sol", backend: "codex", effortLevels: ["high", "max"] },
];
const hosts: HostInfo[] = [
  { id: "local", label: "Build", type: "local", connected: true, taskChat: true },
  { id: "other", label: "Build", type: "remote", connected: true, taskChat: true },
  { id: "cold", label: "Cold", type: "remote", connected: false, taskChat: true },
];
const project: Project = {
  id: "atlas",
  name: "Atlas",
  root: "/atlas",
  leadWorkspaceId: "lead",
  createdAt: Date.now(),
  objectives: [],
};
const agent: AgentInfo = {
  id: "builder",
  name: "Builder",
  model: "gpt-sol",
  avatar: "",
  color: "",
  isDefault: true,
};
const workspace = (id: string, data?: Partial<Workspace>): Workspace => ({
  id,
  name: id,
  hostId: "local",
  project: "",
  cwd: `/repo/${id}`,
  agents: [],
  messages: [],
  createdAt: Date.now(),
  ...data,
});
const lead = () =>
  workspace("lead", {
    name: "Atlas Lead",
    cwd: project.root,
    projectLink: { projectId: project.id, role: "lead" },
  });
const atlasWorker = () =>
  workspace("worker", {
    name: "Atlas Worker",
    projectLink: { projectId: project.id, role: "worker" },
  });

function Harness({ children }: { children: (props: ThemeProps) => ReactNode }) {
  const server = useServer();
  const { nav } = useNavigation(null);
  const { controllers, drafts } = useWorkspaceControllers(server, nav, true, false);
  return (
    <NavigationContext.Provider value={nav}>
      <div className="wb-root">
        {children({
          server,
          controllers,
          drafts,
          nav,
          openSettings: () => nav.patch({ settings: "General" }),
        })}
      </div>
    </NavigationContext.Provider>
  );
}

function boot(
  children: (props: ThemeProps) => ReactNode,
  {
    allWorkspaces = [],
    projects = [],
    allHosts = hosts,
    hash = "#/",
  }: {
    allWorkspaces?: Workspace[];
    projects?: Project[];
    allHosts?: HostInfo[];
    hash?: string;
  } = {},
) {
  history.replaceState(null, "", hash);
  render(<Harness>{children}</Harness>);
  const socket = FakeSocket.instances.at(-1)!;
  const receive = (frame: unknown) => act(() => socket.receive(frame));
  act(() => socket.open());
  receive({
    type: "init",
    workspaces: allWorkspaces,
    projects,
    hosts: allHosts,
    config: { presets: [], models, commands: [] },
  });
  return { receive, frames: () => socket.frames() };
}

const activity = () => within(screen.getByRole("navigation", { name: "Activity Bar" }));
const breadcrumb = () => within(screen.getByRole("navigation", { name: "Project breadcrumb" }));
const editor = () => within(screen.getByRole("tablist", { name: "Workspace tabs" }));
const tab = (name: string) => editor().getByRole("tab", { name });
const tabTools = (name: string) => within(tab(name).parentElement!);
const tabNames = () =>
  editor()
    .getAllByRole("tab")
    .map((button) => button.textContent);
const selectedTab = () => editor().getByRole("tab", { selected: true });
const editorTabsKey = "agent-team.workbench.tabs";
const savedWorkspaceTab = (id: string, mode: "chat" | "board" = "chat") => ({
  kind: "workspace",
  id,
  mode,
});

function runCommand(query: string, name: string | RegExp = query) {
  fireEvent.click(screen.getByRole("button", { name: "Command Palette" }));
  const palette = within(screen.getByRole("dialog", { name: "Command Palette" }));
  fireEvent.change(palette.getByRole("combobox"), { target: { value: query } });
  fireEvent.click(palette.getByRole("option", { name }));
}

beforeEach(() => {
  FakeSocket.instances = [];
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the command center usable through fuzzy selection and Promise-returning scrolling", () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  const scroll = vi.fn(() => Promise.resolve());
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
  function Commands(props: ThemeProps) {
    const [mode, setMode] = useState<"menu" | "palette" | null>(null);
    const [primary, setPrimary] = useState(true);
    const togglePrimary = () => setPrimary((open) => !open);
    return (
      <>
        <Titlebar
          {...props}
          primaryOpen={primary}
          secondaryOpen={false}
          menuOpen={mode === "menu"}
          onMenu={() => setMode("menu")}
          onPalette={() => setMode((current) => (current === "palette" ? null : "palette"))}
          onTogglePrimary={togglePrimary}
          onToggleSecondary={() => props.controllers.inspector.setDevices(true)}
          onSearch={() => setPrimary(true)}
          shortcutsDisabled={false}
        />
        {mode && (
          <CommandPalette
            key={mode}
            menu={mode === "menu"}
            onClose={() => setMode(null)}
            commands={[
              ...props.server.workspaces.map((w) => ({
                id: w.id,
                title: w.name,
                icon: "chat",
                detail: w.cwd,
                destination: true,
                run: () => props.controllers.session.onSelectWorkspace(w.id),
              })),
              {
                id: "unavailable",
                title: "Offline action",
                icon: "hosts",
                disabled: true,
                run: props.openSettings,
              },
              {
                id: "devices",
                title: "Browse device files",
                icon: "hosts",
                run: () => props.controllers.inspector.setDevices(true),
              },
              { id: "settings", title: "Settings", icon: "settings", run: props.openSettings },
            ]}
          />
        )}
      </>
    );
  }
  try {
    boot((props) => <Commands {...props} />, {
      allWorkspaces: [
        workspace("one", { name: "Write UI" }),
        workspace("two", { name: "Protocol Sync" }),
      ],
      hash: "#/workspace/one",
    });
    const trigger = screen.getByRole("button", { name: "Command Palette" });
    trigger.focus();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const input = screen.getByRole("combobox", { name: "Search commands and workspaces" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "prtl snc" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(
      screen.getByRole("option", { name: /Protocol Sync/ }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(location.hash).toBe("#/workspace/two");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(document, { key: "b", metaKey: true });
    expect(
      screen.getByRole("button", { name: "Toggle Primary Side Bar" }).getAttribute("aria-pressed"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: `${BRAND_NAME} menu` }));
    const menu = screen.getByRole("menu", { name: "Main menu" });
    expect(within(menu).queryByText("Protocol Sync")).toBeNull();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(location.hash).toBe("#/settings/general");
  } finally {
    if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("shrinks and restores the primary dock and opens it over the stage at 860px", () => {
  vi.stubGlobal("innerWidth", 1440);
  function Layout(props: ThemeProps) {
    const [secondary, setSecondary] = useState(false);
    const { floating, open, setOpen, dismiss } = usePrimarySidebar(secondary);
    const [view, setView] = useState<SidebarView>("projects");
    return (
      <div className="wb-body" data-primary-docked={open && !floating}>
        <ActivityBar
          {...props}
          primaryOpen={open}
          view={view}
          onView={(next) => {
            setView(next);
            setOpen(true);
          }}
          onToggleBoard={() => setSecondary((value) => !value)}
        />
        <Sidebar
          {...props}
          floating={floating}
          open={open}
          view={view}
          onDismiss={dismiss}
          onShowProject={() => {}}
          onStartWorker={() => {}}
          onOpenWorkspace={props.controllers.session.onSelectWorkspace}
          onOpenBoard={props.controllers.inspector.openBoard}
          onSearchHit={() => {}}
          onRenameProject={() => {}}
          onDeleteWorkspace={() => {}}
        />
        <main className="wb-stage" />
        <button type="button" onClick={() => setSecondary((value) => !value)}>
          Toggle inspector
        </button>
      </div>
    );
  }
  boot((props) => (
    <>
      <style>{tokens + css}</style>
      <Layout {...props} />
    </>
  ));
  const aside = screen.getByRole("complementary", { name: "Projects" });
  const slot = aside.parentElement!;
  const stage = screen.getByRole("main");
  const splitter = screen.getByRole("separator", { name: "Primary Side Bar width" });
  vi.spyOn(slot, "offsetWidth", "get").mockReturnValue(256);
  vi.spyOn(stage, "offsetWidth", "get").mockReturnValue(414);
  fireEvent.pointerDown(splitter, { pointerId: 1, button: 0, clientX: 303 });
  fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 397 });
  fireEvent.pointerUp(splitter, { pointerId: 1, clientX: 397 });
  expect(slot.style.width).toBe("280px");
  fireEvent.doubleClick(splitter);
  expect(slot.style.width).toBe("256px");
  fireEvent.keyDown(splitter, { key: "ArrowLeft" });
  expect(slot.style.width).toBe("246px");

  vi.stubGlobal("innerWidth", 860);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(slot.hidden).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Toggle inspector" }));
  expect(slot.hidden).toBe(true);
  expect(stage.parentElement?.getAttribute("data-primary-docked")).toBe("false");
  expect(getComputedStyle(stage.parentElement!).getPropertyValue("--wb-stage-min")).toBe("390px");
  expect(getComputedStyle(stage).containerType).toBe("inline-size");
  fireEvent.click(screen.getByRole("button", { name: "Hosts" }));
  expect(slot.hidden).toBe(false);
  expect(getComputedStyle(slot).position).toBe("absolute");
  expect(screen.getByRole("complementary", { name: "Hosts" })).toBe(aside);
  fireEvent.keyDown(aside, { key: "Escape" });
  expect(slot.hidden).toBe(true);

  vi.stubGlobal("innerWidth", 1440);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(slot.hidden).toBe(false);
  expect(stage.parentElement?.getAttribute("data-primary-docked")).toBe("true");
  expect(getComputedStyle(stage.parentElement!).getPropertyValue("--wb-primary-reserved")).toBe(
    "190px",
  );
});

it("drills into a project without opening its lead and scopes filtering, rename, archive, purge and delete", async () => {
  const link = { projectId: project.id, role: "worker" as const };
  const { frames, receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      lead(),
      workspace("worker", {
        name: "Protocol Worker",
        projectLink: link,
        hostId: "other",
        unread: 2,
        awaitsUser: true,
        lastMessageAt: Date.now() + 1000,
      }),
      workspace("build", { projectLink: link, agents: [{ ...agent, state: "working" }] }),
      workspace("old", { projectLink: link, archivedAt: Date.now() }),
      workspace("draft", { name: "Scratch", hostId: "other", task: true, cwd: "" }),
    ],
    projects: [project, { ...project, id: "extra", name: "Orchid", root: "/orchid" }],
    hash: "#/workspace/draft",
  });
  fireEvent.click(activity().getByRole("button", { name: "Projects" }));
  expect(breadcrumb().getByText("Projects").getAttribute("aria-current")).toBe("page");
  const projects = screen.getByRole("region", { name: "Projects" });
  const group = within(projects).getByRole("button", { name: "Atlas" });
  expect(group.getAttribute("aria-description")).toBe(
    "Sessions running, 1 session waiting for your reply, 2 unread messages",
  );
  expect(within(projects).queryByRole("button", { name: "Protocol Worker" })).toBeNull();
  expect(within(projects).queryByRole("button", { name: "Scratch" })).toBeNull();
  const projectFilter = screen.getByRole("searchbox", { name: "Filter projects" });
  fireEvent.change(projectFilter, { target: { value: "Protocol" } });
  expect(screen.getByText("No matching projects.")).toBeTruthy();
  fireEvent.change(projectFilter, { target: { value: "ATLAS" } });
  const filteredProjects = within(screen.getByRole("region", { name: "Projects" }));
  expect(filteredProjects.queryByRole("button", { name: "Orchid" })).toBeNull();
  fireEvent.click(filteredProjects.getByRole("button", { name: "Atlas" }));
  expect(location.hash).toBe("#/workspace/draft");
  expect(screen.getByRole("tab", { name: "Scratch", selected: true })).toBeTruthy();
  expect(breadcrumb().getByText("Atlas").getAttribute("aria-current")).toBe("page");
  const filter = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter sessions" });
  expect(filter.value).toBe("");
  expect(document.activeElement).toBe(filter);
  const sessions = within(screen.getByRole("region", { name: "Atlas sessions" }));
  expect(sessions.getAllByRole("button")[0].getAttribute("aria-label")).toBe("Atlas Lead");
  expect(sessions.getByRole("button", { name: "Atlas Lead" }).textContent).toContain("Leader");
  fireEvent.change(filter, { target: { value: "protocol" } });
  expect(sessions.queryByRole("button", { name: "Atlas Lead" })).toBeNull();
  expect(
    sessions.getByRole("button", { name: "Protocol Worker" }).getAttribute("aria-description"),
  ).toContain("Worker, Build (other), online");
  fireEvent.click(screen.getByRole("button", { name: "Archive Protocol Worker" }));
  expect(frames()).toContainEqual({ type: "archive_workspace", workspaceId: "worker" });
  fireEvent.change(filter, { target: { value: "" } });

  fireEvent.click(screen.getByRole("button", { name: "Actions for Atlas" }));
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const rename = screen.getByRole("dialog", { name: "Rename project" });
  fireEvent.change(within(rename).getByRole("textbox", { name: "Project name" }), {
    target: { value: " Atlas Two " },
  });
  fireEvent.click(within(rename).getByRole("button", { name: "Rename" }));
  expect(frames()).toContainEqual({
    type: "rename_project",
    projectId: "atlas",
    name: "Atlas Two",
  });

  fireEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  const purge = screen.getByRole("dialog", { name: "Delete archived sessions" });
  expect(frames().some((frame) => frame.type === "purge_archived")).toBe(false);
  fireEvent.click(within(purge).getByRole("button", { name: "Delete all" }));
  expect(frames()).toContainEqual({ type: "purge_archived", projectId: "atlas" });

  fireEvent.click(screen.getByRole("button", { name: "Actions for Atlas" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const deletion = screen.getByRole("dialog", { name: "Delete project Atlas" });
  fireEvent.click(within(deletion).getByRole("button", { name: "Delete project" }));
  expect(frames()).toContainEqual({ type: "delete_project", projectId: "atlas" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  receive({ type: "project_deleted", projectId: project.id });
  expect(breadcrumb().getByText("Projects").getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("region", { name: "Atlas sessions" })).toBeNull();
});

it("splits unread badges and keeps Settings and the replay command in their intended controls", async () => {
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      { ...lead(), unread: 8 },
      workspace("worker", { unread: 3, projectLink: { projectId: project.id, role: "worker" } }),
      workspace("scratch", { unread: 4, task: true, cwd: "" }),
      workspace("folder", { unread: 6 }),
    ],
    projects: [project],
    hash: "#/workspace/lead",
  });
  const bar = activity();
  const projects = bar.getByRole("button", { name: "Projects" });
  const conversations = bar.getByRole("button", { name: "Conversations" });
  expect(projects.textContent).toBe("3");
  expect(projects.getAttribute("aria-description")).toBe("3 unread messages");
  expect(conversations.textContent).toBe("10");
  expect(conversations.getAttribute("aria-description")).toBe("10 unread messages");
  for (const label of ["Search", "Project Board", "Hosts"]) {
    expect(bar.getByRole("button", { name: label })).toBeTruthy();
  }
  expect(screen.getAllByRole("button", { name: "Settings" })).toEqual([
    bar.getByRole("button", { name: "Settings" }),
  ]);
  expect(screen.queryByRole("button", { name: "Replay rendering demo" })).toBeNull();

  runCommand("Show Conversations");
  expect(conversations.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "scratch" }));
  expect(projects.textContent).toBe("11");
  expect(conversations.textContent).toBe("6");
  runCommand("Show Projects");
  expect(projects.getAttribute("aria-pressed")).toBe("true");
  expect(breadcrumb().getByText("Projects").getAttribute("aria-current")).toBe("page");
  runCommand("Replay rendering demo");
  await waitFor(() => expect(location.hash).toBe("#/workspace/replay-demo"));
  expect(conversations.getAttribute("aria-pressed")).toBe("true");
});

it("opens session tabs in order, reuses them, and scrolls keyboard and sidebar selections into view", () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  const scroll = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
  const title = "A long running session with a title that overflows the editor tab";
  try {
    boot(
      (props) => (
        <>
          <style>{tokens + css + streamCss}</style>
          <Shell {...props} />
        </>
      ),
      {
        allWorkspaces: [
          workspace("first"),
          workspace("running", {
            name: title,
            unread: 4,
            agents: [{ ...agent, state: "working" }],
          }),
          workspace("offline", { hostId: "cold" }),
        ],
        hash: "#/workspace/first",
      },
    );
    const sidebar = within(screen.getByRole("complementary", { name: "Conversations" }));
    fireEvent.click(sidebar.getByRole("button", { name: title }));
    expect(scroll.mock.contexts.at(-1)).toBe(tab(title));
    expect(scroll).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    runCommand("offline", /^offline/);
    fireEvent.click(sidebar.getByRole("button", { name: "first" }));
    expect(tabNames()).toEqual(["first", title, "offline"]);
    expect(selectedTab()).toBe(tab("first"));
    expect(tab(title).title).toContain(title);
    expect(tab(title).getAttribute("data-unread")).toBe("true");
    expect(tab(title).getAttribute("aria-description")).toContain("4 unread");
    const dot = tab(title).querySelector(".wb-dot")!;
    expect(dot.getAttribute("data-tone")).toBe("working");
    expect(getComputedStyle(dot).animation).toContain("wb-quiet-pulse");
    expect(tab("offline").querySelector('.wb-dot[data-tone="offline"]')).toBeTruthy();
    expect(
      getComputedStyle(screen.getByRole("tablist", { name: "Workspace tabs" })).overflowX,
    ).toBe("auto");
    expect(getComputedStyle(tab(title).querySelector(".wb-editor-name")!).textOverflow).toBe(
      "ellipsis",
    );
    expect(tabTools(title).getAllByRole("button")).toEqual([
      tabTools(title).getByRole("button", { name: `Close ${title} tab` }),
    ]);
    fireEvent.keyDown(tab("first"), { key: "End" });
    expect(selectedTab()).toBe(tab("offline"));
    expect(document.activeElement).toBe(tab("offline"));
    fireEvent.keyDown(tab("offline"), { key: "ArrowLeft" });
    expect(selectedTab()).toBe(tab(title));
    expect(scroll.mock.contexts.at(-1)).toBe(tab(title));
    runCommand(title, /^A long running session/);
    expect(scroll.mock.contexts.at(-1)).toBe(tab(title));
    expect(location.hash).toBe("#/workspace/running");
  } finally {
    if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("keeps each project tab's mode and switches from another tab's action buttons", () => {
  const other = { ...project, id: "second", name: "Second", leadWorkspaceId: "second-lead" };
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      workspace("scratch", { agents: [agent] }),
      lead(),
      workspace("second-lead", {
        name: "Second Lead",
        projectLink: { projectId: other.id, role: "lead" },
      }),
    ],
    projects: [project, other],
    hash: "#/workspace/scratch",
  });
  runCommand("Atlas Lead", /^Atlas Lead/);
  runCommand("Second Lead", /^Second Lead/);
  const atlas = tabTools("Atlas Lead");
  const second = tabTools("Second Lead");
  expect(tab("Atlas Lead").querySelector("button")).toBeNull();
  fireEvent.click(atlas.getByRole("button", { name: "Show Board for Atlas Lead", pressed: false }));
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  expect(tab("Atlas Lead").querySelector("svg")).toBeTruthy();
  expect(
    atlas.getByRole("button", { name: "Show Board for Atlas Lead", pressed: true }),
  ).toBeTruthy();
  expect(
    atlas.getByRole("button", { name: "Show conversation for Atlas Lead", pressed: false }),
  ).toBeTruthy();
  fireEvent.click(tab("Second Lead"));
  expect(screen.queryByRole("region", { name: "Atlas board" })).toBeNull();
  fireEvent.click(second.getByRole("button", { name: "Show Board for Second Lead" }));
  expect(screen.getByRole("region", { name: "Second board" })).toBeTruthy();
  fireEvent.click(tab("scratch"));
  expect(screen.queryByRole("region", { name: "Second board" })).toBeNull();
  fireEvent.click(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  fireEvent.click(second.getByRole("button", { name: "Show conversation for Second Lead" }));
  expect(selectedTab()).toBe(tab("Second Lead"));
  expect(location.hash).toBe("#/workspace/second-lead");
  expect(
    second.getByRole("button", { name: "Show conversation for Second Lead", pressed: true }),
  ).toBeTruthy();
  fireEvent.click(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  fireEvent.click(tab("Second Lead"));
  expect(screen.queryByRole("region", { name: "Second board" })).toBeNull();
  expect(tabNames()).toEqual(["scratch", "Atlas Lead", "Second Lead"]);
});

it("closes background tabs and restores the adjacent Board on either side of the selected tab", () => {
  const worker = workspace("worker", { projectLink: { projectId: project.id, role: "worker" } });
  const { frames } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), worker],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  runCommand("Atlas Lead", /^Atlas Lead/);
  runCommand("worker", /^worker/);
  fireEvent.click(tabTools("worker").getByRole("button", { name: "Show Board for worker" }));
  fireEvent.click(tab("Atlas Lead"));
  fireEvent.click(tabTools("scratch").getByRole("button", { name: "Close scratch tab" }));
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(location.hash).toBe("#/workspace/lead");
  fireEvent.click(tabTools("Atlas Lead").getByRole("button", { name: "Close Atlas Lead tab" }));
  expect(selectedTab()).toBe(tab("worker"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  runCommand("scratch", /^scratch/);
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
  fireEvent(tab("scratch"), down);
  expect(down.defaultPrevented).toBe(true);
  fireEvent(tab("scratch"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(tabNames()).toEqual(["worker"]);
  expect(selectedTab()).toBe(tab("worker"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  expect(
    frames().filter((frame) =>
      ["archive_workspace", "delete_workspace"].includes(String(frame.type)),
    ),
  ).toEqual([]);
});

it("selects the tab to the right when a Board leader and project are deleted in separate frames", () => {
  const orchid = { ...project, id: "orchid", name: "Orchid", leadWorkspaceId: "orchid-lead" };
  const scratch = savedWorkspaceTab("scratch");
  const survivor = savedWorkspaceTab("orchid-lead", "board");
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([scratch, savedWorkspaceTab("lead", "board"), survivor]),
  );
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      workspace("scratch"),
      lead(),
      workspace("orchid-lead", {
        name: "Orchid Lead",
        projectLink: { projectId: orchid.id, role: "lead" },
      }),
    ],
    projects: [project, orchid],
    hash: "#/project/atlas/board",
  });
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  receive({ type: "workspace_deleted", workspaceId: "lead" });
  receive({ type: "project_deleted", projectId: project.id });
  expect(tabNames()).toEqual(["scratch", "Orchid Lead"]);
  expect(location.hash).toBe("#/project/orchid/board");
  expect(selectedTab()).toBe(tab("Orchid Lead"));
  expect(screen.getByRole("region", { name: "Orchid board" })).toBeTruthy();
  expect(localStorage.getItem(editorTabsKey)).toBe(JSON.stringify([scratch, survivor]));
});

it("selects the Board tab to the left when the selected empty project is deleted", () => {
  const empty = { ...project, id: "empty", name: "Empty", leadWorkspaceId: null };
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([
      savedWorkspaceTab("lead", "board"),
      { kind: "project", id: empty.id, mode: "board" },
    ]),
  );
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [lead()],
    projects: [project, empty],
    hash: "#/project/empty/board",
  });
  expect(selectedTab()).toBe(tab("Empty"));
  receive({ type: "project_deleted", projectId: empty.id });
  expect(location.hash).toBe("#/project/atlas/board");
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

it("restores a saved Board tab when the Board deep link points to a missing project", () => {
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([savedWorkspaceTab("scratch"), savedWorkspaceTab("lead", "board")]),
  );
  localStorage.setItem("activeWsId", "lead");
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead()],
    projects: [project],
    hash: "#/project/missing/board",
  });
  expect(location.hash).toBe("#/project/atlas/board");
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

it("restores the neighbor of a remembered Board deleted while offline without history state", () => {
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([
      savedWorkspaceTab("scratch"),
      savedWorkspaceTab("notes"),
      savedWorkspaceTab("deleted-lead", "board"),
      savedWorkspaceTab("lead", "board"),
    ]),
  );
  localStorage.setItem("activeWsId", "deleted-lead");
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), workspace("notes"), lead()],
    projects: [project],
    hash: "#/project/deleted/board",
  });
  expect(tabNames()).toEqual(["scratch", "notes", "Atlas Lead"]);
  expect(location.hash).toBe("#/project/atlas/board");
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

it("opens a valid Board on Back after its prior worker was deleted while in another tab", async () => {
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([savedWorkspaceTab("scratch"), savedWorkspaceTab("worker", "board")]),
  );
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), atlasWorker()],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  fireEvent.click(tab("Atlas Worker"));
  expect(location.hash).toBe("#/project/atlas/board");
  fireEvent.click(tab("scratch"));
  receive({ type: "workspace_deleted", workspaceId: "worker" });
  expect(tabNames()).toEqual(["scratch"]);
  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/project/atlas/board"));
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

it("keeps the start stage when the last Board tab's project is deleted", () => {
  const empty = { ...project, leadWorkspaceId: null };
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("unopened")],
    projects: [empty],
    hash: "#/project/atlas/board",
  });
  expect(selectedTab()).toBe(tab("Atlas"));
  receive({ type: "project_deleted", projectId: empty.id });
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("region", { name: "Start a workspace" })).toBeTruthy();
  expect(screen.queryByRole("tablist", { name: "Workspace tabs" })).toBeNull();
});

it("keeps keyboard focus in the editor tabs while moving through a Board tab", () => {
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([
      savedWorkspaceTab("scratch"),
      savedWorkspaceTab("lead", "board"),
      savedWorkspaceTab("next"),
    ]),
  );
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), workspace("next")],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  act(() => tab("scratch").focus());
  for (const [key, name] of [
    ["ArrowRight", "Atlas Lead"],
    ["ArrowRight", "next"],
    ["ArrowLeft", "Atlas Lead"],
    ["ArrowLeft", "scratch"],
  ]) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(selectedTab()).toBe(tab(name));
    expect(document.activeElement).toBe(tab(name));
    if (name === "Atlas Lead")
      expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  }
});

it("returns focus to the selected tab when Esc closes a Board shared by two tabs", () => {
  localStorage.setItem(
    editorTabsKey,
    JSON.stringify([
      savedWorkspaceTab("scratch"),
      savedWorkspaceTab("lead", "board"),
      savedWorkspaceTab("worker", "board"),
    ]),
  );
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), atlasWorker()],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  act(() => tab("scratch").focus());
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(selectedTab()).toBe(tab("Atlas Worker"));
  act(() => screen.getByRole("region", { name: "Atlas board" }).focus());
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(location.hash).toBe("#/workspace/worker");
  expect(document.activeElement).toBe(tab("Atlas Worker"));
});

it("opens the leader tab from a project row and reuses project tabs from Activity Bar and the palette", () => {
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), atlasWorker()],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  const projects = () => within(screen.getByRole("complementary", { name: "Projects" }));
  fireEvent.click(activity().getByRole("button", { name: "Projects" }));
  fireEvent.click(projects().getByRole("button", { name: "Open Atlas Board" }));
  expect(tabNames()).toEqual(["scratch", "Atlas Lead"]);
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(
    tabTools("Atlas Lead").getByRole("button", {
      name: "Show Board for Atlas Lead",
      pressed: true,
    }),
  ).toBeTruthy();
  fireEvent.click(projects().getByRole("button", { name: "Atlas Worker" }));
  fireEvent.click(activity().getByRole("button", { name: "Project Board" }));
  expect(selectedTab()).toBe(tab("Atlas Worker"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
  fireEvent.click(tab("scratch"));
  runCommand("Atlas Board", /^Atlas Board/);
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  expect(tabNames()).toEqual(["scratch", "Atlas Lead", "Atlas Worker"]);
});

it("opens Board from the project breadcrumb on an existing worker tab", () => {
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [workspace("scratch"), lead(), atlasWorker()],
    projects: [project],
    hash: "#/workspace/scratch",
  });
  runCommand("Atlas Worker", /^Atlas Worker/);
  fireEvent.click(tab("scratch"));
  fireEvent.click(activity().getByRole("button", { name: "Projects" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Projects" }));
  fireEvent.click(sidebar.getByRole("button", { name: "Atlas" }));
  const breadcrumbBoard = sidebar.getByRole("button", { name: "Open Atlas Board" });
  expect(breadcrumbBoard.closest(".wb-side-tools")).toBeTruthy();
  fireEvent.click(breadcrumbBoard);
  expect(tabNames()).toEqual(["scratch", "Atlas Worker"]);
  expect(selectedTab()).toBe(tab("Atlas Worker"));
  expect(screen.getByRole("region", { name: "Atlas board" })).toBeTruthy();
});

it("opens Board for projects without a leader or any sessions", () => {
  const withoutLeader = { ...project, id: "orchid", name: "Orchid", leadWorkspaceId: null };
  const empty = { ...project, id: "empty", name: "Empty", leadWorkspaceId: null };
  boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      workspace("scratch"),
      workspace("orchid-worker", {
        name: "Orchid Worker",
        projectLink: { projectId: withoutLeader.id, role: "worker" },
      }),
    ],
    projects: [withoutLeader, empty],
    hash: "#/workspace/scratch",
  });
  runCommand("Orchid Board", /^Orchid Board/);
  expect(selectedTab()).toBe(tab("Orchid Worker"));
  expect(screen.getByRole("region", { name: "Orchid board" })).toBeTruthy();
  runCommand("Empty Board", /^Empty Board/);
  expect(selectedTab()).toBe(tab("Empty"));
  expect(screen.getByRole("region", { name: "Empty board" })).toBeTruthy();
  expect(tabTools("Empty").getAllByRole("button")).toEqual([
    tabTools("Empty").getByRole("button", { name: "Close Empty tab" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Close board" }));
  expect(selectedTab()).toBe(tab("Orchid Worker"));
  expect(screen.getByRole("region", { name: "Orchid board" })).toBeTruthy();
});

it("creates projects and workers and keeps archived projects available for Board and Restore", async () => {
  const past: Project = {
    ...project,
    id: "past",
    name: "Past project",
    root: "/past",
    leadWorkspaceId: "past-lead",
    archivedAt: Date.now(),
  };
  const { frames } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      lead(),
      workspace("scratch", { task: true, cwd: "" }),
      workspace("past-lead", {
        archivedAt: past.archivedAt,
        projectLink: { projectId: past.id, role: "lead" },
      }),
      workspace("past-worker", {
        archivedAt: past.archivedAt,
        projectLink: { projectId: past.id, role: "worker" },
      }),
    ],
    projects: [project, past],
    hash: "#/workspace/scratch",
  });
  fireEvent.click(activity().getByRole("button", { name: "Projects" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Projects" }));
  fireEvent.click(sidebar.getByRole("button", { name: "New project" }));
  expect(screen.getByRole("dialog", { name: "New project" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/scratch"));

  fireEvent.click(sidebar.getByRole("button", { name: "New worker in Atlas" }));
  let dialog = within(screen.getByRole("dialog", { name: "New workspace" }));
  expect(dialog.getByLabelText<HTMLInputElement>("Path").value).toBe("/atlas");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/scratch"));
  fireEvent.click(sidebar.getByRole("button", { name: "Actions for Atlas" }));
  fireEvent.click(sidebar.getByRole("button", { name: "Archive" }));
  expect(frames()).toContainEqual({ type: "archive_project", projectId: "atlas", archived: true });

  const archivedProjects = sidebar.getByRole("button", { name: "Archived projects" });
  expect(archivedProjects.getAttribute("aria-expanded")).toBe("false");
  expect(sidebar.queryByRole("button", { name: "Past project" })).toBeNull();
  fireEvent.click(archivedProjects);
  expect(archivedProjects.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(sidebar.getByRole("button", { name: "Past project" }));
  expect(breadcrumb().getByText("Past project").getAttribute("aria-current")).toBe("page");
  expect(sidebar.queryByRole("button", { name: "New worker in Past project" })).toBeNull();
  expect(sidebar.getByRole("button", { name: "past-lead" })).toBeTruthy();
  expect(sidebar.queryByRole("button", { name: "past-worker" })).toBeNull();
  fireEvent.click(sidebar.getByRole("button", { name: "Archived (1)" }));
  expect(sidebar.getByRole("button", { name: "past-worker" })).toBeTruthy();
  fireEvent.click(sidebar.getByRole("button", { name: "Actions for Past project" }));
  fireEvent.click(sidebar.getByRole("button", { name: "Restore" }));
  expect(frames()).toContainEqual({ type: "archive_project", projectId: "past", archived: false });
  fireEvent.click(sidebar.getByRole("button", { name: "Open Past project Board" }));
  expect(location.hash).toBe("#/project/past/board");
  expect(selectedTab()).toBe(tab("past-lead"));
  expect(
    tabTools("past-lead").getByRole("button", { name: "Show Board for past-lead", pressed: true }),
  ).toBeTruthy();
  fireEvent.click(breadcrumb().getByRole("button", { name: "Projects" }));
  fireEvent.click(sidebar.getByRole("button", { name: "Atlas" }));
  fireEvent.click(sidebar.getByRole("button", { name: "New worker in Atlas" }));
  dialog = within(screen.getByRole("dialog", { name: "New workspace" }));
  expect(dialog.getByLabelText<HTMLInputElement>("Path").value).toBe("/atlas");
});

it("keeps Projects at the first level when deleting its active lead and project", () => {
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [lead(), workspace("scratch", { task: true, cwd: "" })],
    projects: [project],
    hash: "#/workspace/lead",
  });
  expect(breadcrumb().getByText("Atlas").getAttribute("aria-current")).toBe("page");
  receive({ type: "workspace_deleted", workspaceId: "lead" });
  expect(location.hash).toBe("#/workspace/scratch");
  receive({ type: "project_deleted", projectId: project.id });
  expect(breadcrumb().getByText("Projects").getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("navigation", { name: "Project breadcrumb" })?.textContent).toBe(
    "Projects",
  );
});

it("follows the next session when a worker is deleted from an existing project", () => {
  const { receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      { ...lead(), createdAt: 1 },
      workspace("worker", { projectLink: { projectId: project.id, role: "worker" } }),
      workspace("scratch", { task: true, cwd: "", createdAt: 2 }),
    ],
    projects: [project],
    hash: "#/workspace/worker",
  });
  expect(breadcrumb().getByText("Atlas")).toBeTruthy();
  receive({ type: "workspace_deleted", workspaceId: "worker" });
  expect(location.hash).toBe("#/workspace/scratch");
  const sidebar = within(screen.getByRole("complementary", { name: "Conversations" }));
  expect(sidebar.getByRole("button", { name: "scratch", current: true })).toBeTruthy();
});

it("flattens independent sessions by recency and retains device details, creation and archive actions", async () => {
  const path = "D:\\src\\sample\\";
  const { frames } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [
      lead(),
      workspace("older folder", { cwd: path, hostId: "other", createdAt: 10 }),
      workspace("local folder", { cwd: "/work/current", createdAt: 11, lastMessageAt: 50 }),
      workspace("remote folder", { cwd: path, hostId: "other", createdAt: 20 }),
      workspace("paused chat", { cwd: "", task: true, hostId: "cold", createdAt: 30 }),
      workspace("local chat", { cwd: "", task: true, createdAt: 15 }),
      workspace("old loose chat", { cwd: "", task: true, archivedAt: 1, hostId: "other" }),
      workspace("old member", {
        archivedAt: 1,
        projectLink: { projectId: "atlas", role: "worker" },
      }),
    ],
    projects: [project],
    hash: "#/workspace/local%20folder",
  });
  const sidebar = within(screen.getByRole("complementary", { name: "Conversations" }));
  const sessions = within(sidebar.getByRole("region", { name: "Conversations" }));
  const names = sessions.getAllByRole("button", {
    name: /^(local folder|paused chat|remote folder|local chat|older folder)$/,
  });
  expect(names.map((button) => button.getAttribute("aria-label"))).toEqual([
    "local folder",
    "paused chat",
    "remote folder",
    "local chat",
    "older folder",
  ]);
  expect(sessions.queryByRole("button", { name: "Atlas Lead" })).toBeNull();
  expect(sessions.getByRole("button", { name: "local folder" }).textContent).toContain("current");
  expect(sessions.getByRole("button", { name: "local chat" }).textContent).toContain(
    "Build (local)",
  );
  const remote = sessions.getByRole("button", { name: "remote folder" });
  expect(remote.textContent).toContain("sample · Build (other)");
  expect(remote.title).toContain(`${path}\nBuild (other) · online`);
  const offline = sessions.getByRole("button", { name: "paused chat" });
  expect(offline.textContent).toContain("Cold · offline");
  expect(offline.getAttribute("aria-description")).toContain("Cold, offline");
  expect(sidebar.queryByRole("region", { name: "Standalone" })).toBeNull();

  const filter = sidebar.getByRole("searchbox", { name: "Filter sessions" });
  fireEvent.change(filter, { target: { value: "sample" } });
  expect(sessions.queryByRole("button", { name: "local folder" })).toBeNull();
  expect(sessions.getByRole("button", { name: "older folder" })).toBeTruthy();
  fireEvent.change(filter, { target: { value: "" } });
  fireEvent.click(
    within(remote.parentElement!).getByRole("button", { name: `New workspace in ${path}` }),
  );
  const form = () => within(screen.getByRole("dialog", { name: "New workspace" }));
  expect(form().getByLabelText<HTMLInputElement>("Path").value).toBe(path);
  expect(form().getByLabelText<HTMLSelectElement>("Host").value).toBe("other");
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/local%20folder"));
  fireEvent.click(sidebar.getByRole("button", { name: "New workspace" }));
  expect(form().getByLabelText<HTMLInputElement>("Path").value).toBe("~");
  expect(form().getByLabelText<HTMLSelectElement>("Host").value).toBe("local");
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/local%20folder"));
  fireEvent.click(sidebar.getByRole("button", { name: "New conversation" }));
  const conversation = within(screen.getByRole("dialog", { name: "New conversation" }));
  fireEvent.click(conversation.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/local%20folder"));

  fireEvent.click(sidebar.getByRole("button", { name: "Archive local chat" }));
  expect(frames()).toContainEqual({ type: "archive_workspace", workspaceId: "local chat" });
  fireEvent.click(sidebar.getByRole("button", { name: "Archived (1)" }));
  expect(sidebar.queryByRole("button", { name: "old member" })).toBeNull();
  fireEvent.click(sidebar.getByRole("button", { name: "Restore old loose chat" }));
  expect(frames()).toContainEqual({ type: "unarchive_workspace", workspaceId: "old loose chat" });
  fireEvent.click(sidebar.getByRole("button", { name: "Delete old loose chat" }));
  const deletion = within(screen.getByRole("dialog", { name: "Delete old loose chat" }));
  fireEvent.click(deletion.getByRole("button", { name: "Delete workspace" }));
  expect(frames()).toContainEqual({ type: "delete_workspace", workspaceId: "old loose chat" });
  fireEvent.click(sidebar.getByRole("button", { name: "Clear" }));
  const purge = within(screen.getByRole("dialog", { name: "Delete archived sessions" }));
  expect(purge.getByText(/the 1 archived session/)).toBeTruthy();
  fireEvent.click(purge.getByRole("button", { name: "Delete all" }));
  expect(frames()).toContainEqual({ type: "purge_archived", projectId: null });
});

it("jumps from Board to a history hit on another host and restores the query on Back", async () => {
  const { receive, frames } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [lead(), workspace("history", { name: "Remote history", hostId: "other" })],
    projects: [project],
    hash: "#/project/atlas/board",
  });
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  fireEvent.click(activity().getByRole("button", { name: "Search" }));
  const input = screen.getByRole<HTMLInputElement>("searchbox", {
    name: "Search workspace history",
  });
  fireEvent.change(input, { target: { value: "palette" } });
  await waitFor(() => expect(frames()).toContainEqual({ type: "search", query: "palette" }));
  receive({
    type: "search_results",
    query: "palette",
    hits: [
      {
        workspaceId: "history",
        workspaceName: "Remote history",
        messageId: "result",
        timestamp: Date.now(),
        snippet: "Testing the palette on another device",
      },
    ],
  });
  const hit = screen.getByRole("button", { name: /Remote history/ });
  expect(within(hit).getByText("palette").tagName).toBe("MARK");
  fireEvent.click(hit);
  expect(location.hash).toBe("#/workspace/history/message/result");
  expect(tabNames()).toEqual(["Atlas Lead", "Remote history"]);
  expect(selectedTab()).toBe(tab("Remote history"));
  expect(input.value).toBe("");
  expect(screen.getByRole("complementary", { name: "Conversations" })).toBeTruthy();
  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/project/atlas/board"));
  expect(selectedTab()).toBe(tab("Atlas Lead"));
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", { name: "Search workspace history" }).value,
    ).toBe("palette"),
  );
});

it("restores Search on Back when jumping to the same message closes Files", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(Response.json({ kind: "dir", path: ".", entries: [], truncated: false })),
  );
  const { receive, frames } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [lead()],
    projects: [project],
    hash: "#/workspace/lead/message/result",
  });
  fireEvent.click(screen.getByRole("button", { name: "Toggle Secondary Side Bar" }));
  expect(location.hash).toBe("#/workspace/lead/files");
  fireEvent.click(activity().getByRole("button", { name: "Search" }));
  const input = () =>
    screen.getByRole<HTMLInputElement>("searchbox", { name: "Search workspace history" });
  fireEvent.change(input(), { target: { value: "same message" } });
  await waitFor(() => expect(frames()).toContainEqual({ type: "search", query: "same message" }));
  receive({
    type: "search_results",
    query: "same message",
    hits: [
      {
        workspaceId: "lead",
        workspaceName: "Atlas Lead",
        messageId: "result",
        timestamp: 1,
        snippet: "same message",
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: /Atlas Lead.*same message/ }));
  expect(location.hash).toBe("#/workspace/lead/message/result");
  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/workspace/lead/files"));
  expect(input().value).toBe("same message");
  expect(screen.getByRole("tab", { selected: true, name: /Files/ })).toBeTruthy();
});

it("starts conversations and workers on the right device, remembers models and reacts to an offline host", async () => {
  const { frames, receive } = boot((props) => <Shell {...props} />, {
    allWorkspaces: [lead()],
    projects: [{ ...project, root: "", taskProject: true }],
    hash: "#/workspace/lead",
  });
  fireEvent.click(activity().getByRole("button", { name: "Hosts" }));
  const remote = screen.getByRole("region", { name: "Build (other)" });
  const offline = screen.getByRole("region", { name: "Cold" });
  expect(
    within(offline).getByRole<HTMLButtonElement>("button", { name: "New conversation" }).disabled,
  ).toBe(true);
  fireEvent.click(within(remote).getByRole("button", { name: "New conversation" }));
  expect(location.hash).toBe("#/start/conversation?device=other");
  const model = screen.getByRole("combobox", { name: "Model" });
  fireEvent.change(model, { target: { value: "gpt-sol" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Reasoning effort" }), {
    target: { value: "max" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(frames()).toContainEqual({
    type: "create_task",
    name: "Temporary conversation",
    hostId: "other",
    model: "gpt-sol",
    effort: "max",
  });
  await waitFor(() => expect(location.hash).toBe("#/workspace/lead"));

  fireEvent.click(within(remote).getByRole("button", { name: "New conversation" }));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Model" }).value).toBe("gpt-sol");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Reasoning effort" }).value).toBe(
    "max",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/lead"));

  fireEvent.click(within(remote).getByRole("button", { name: "New worker" }));
  expect(location.hash).toBe("#/project/atlas/new-worker?device=other");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Model" }).value).toBe("");
  receive({
    type: "hosts_update",
    hosts: hosts.map((host) => (host.id === "other" ? { ...host, connected: false } : host)),
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  expect(screen.getByRole("option", { name: "Build (other) · unavailable" })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Device" }), {
    target: { value: "local" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
    target: { value: "claude-opus" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(frames()).toContainEqual({
    type: "create_task",
    name: "Worker",
    hostId: "local",
    model: "claude-opus",
    projectId: "atlas",
  });
});

it("creates a project and opens device files from a zero-workspace start stage", async () => {
  const { frames } = boot((props) => (
    <>
      <StartStage {...props} />
      <WorkspaceDialogs {...props} operation={null} onCloseOperation={() => {}} />
    </>
  ));
  fireEvent.click(screen.getByRole("button", { name: "Browse device files" }));
  expect(location.hash).toBe("#/devices");
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  const form = screen.getByRole("dialog", { name: "New project" });
  fireEvent.change(within(form).getByLabelText("Host"), { target: { value: "other" } });
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "New repo" } });
  fireEvent.change(within(form).getByLabelText("Path"), {
    target: { value: "D:/projects/new-repo" },
  });
  await waitFor(() =>
    expect(frames()).toContainEqual({
      type: "list_dirs",
      prefix: "D:/projects/new-repo",
      hostId: "other",
    }),
  );
  fireEvent.click(within(form).getByRole("button", { name: "Create" }));
  expect(frames()).toContainEqual({
    type: "create_project",
    name: "New repo",
    path: "D:/projects/new-repo",
    hostId: "other",
  });
});

it("shows scoped metrics, all quota windows, background work and the real account and snapshot actions", async () => {
  const task = vi.fn();
  const snapshot = vi.fn(() => Promise.resolve(Response.json({ path: "fixture.json" })));
  vi.stubGlobal("fetch", snapshot);
  function Bar(props: ThemeProps) {
    const [telemetry, setTelemetry] = useState(false);
    return (
      <>
        <StatusBar
          {...props}
          tasksOpen={false}
          telemetryOpen={telemetry}
          onToggleTasks={task}
          onShowHosts={() => {}}
          onShowChanges={() => props.controllers.inspector.selectPanel("changes")}
          onToggleTelemetry={() => setTelemetry((open) => !open)}
        />
        <output>{props.controllers.notice}</output>
      </>
    );
  }
  const reset = Math.round(Date.now() / 1000) + 3600;
  const { frames } = boot(
    (props) => (
      <>
        <style>{tokens + css}</style>
        <Bar {...props} />
      </>
    ),
    {
      allWorkspaces: [
        workspace("metrics", {
          hostId: "other",
          agents: [
            {
              ...agent,
              context: { tokens: 13_000, window: 200_000 },
              backgroundTasks: [{ id: "x", type: "monitor", description: "Monitor", since: 0 }],
            },
          ],
        }),
      ],
      allHosts: hosts.map((host) =>
        host.id !== "other"
          ? host
          : {
              ...host,
              accounts: ["one", "two"],
              defaultAccount: "one",
              metrics: { cpuUsage: 19, memUsed: 12, memTotal: 24 },
              quota: [
                {
                  label: "Codex",
                  fiveHour: { utilization: 0.41, resetsAt: reset },
                  sevenDay: { utilization: 0.82, resetsAt: reset },
                  fetchedAt: 0,
                },
                {
                  label: "Antigravity",
                  source: "agy",
                  credits: { remaining: 9, total: 20 },
                  fiveHour: null,
                  sevenDay: null,
                  fetchedAt: 0,
                },
              ],
            },
      ),
      hash: "#/workspace/metrics",
    },
  );
  act(() =>
    recordTransfer("metrics", {
      route: "direct",
      direction: "Download",
      at: Date.now(),
      size: 256,
      duration: 100,
    }),
  );
  expect(screen.getByRole("button", { name: "P2P direct" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "1 task" }));
  expect(task).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "13k / 200k" })).toBeTruthy();
  const usage = screen.getByRole("button", { name: "Telemetry and quotas" });
  expect(usage.textContent).toBe("CPU 19% · Mem 50% · Codex 82%");
  fireEvent.click(usage);
  const popover = screen.getByRole("dialog", { name: "Telemetry and quotas" });
  const meters = within(popover).getAllByRole("meter");
  expect(meters).toHaveLength(3);
  expect(meters.map((meter) => getComputedStyle(meter.firstElementChild!).backgroundColor)).toEqual(
    Array<string>(3).fill("var(--text-secondary)"),
  );
  expect(getComputedStyle(popover).getPropertyValue("--text-secondary")).toBe("#8b949e");
  expect(
    within(popover).getByRole("meter", { name: "Codex · 7d" }).getAttribute("aria-valuenow"),
  ).toBe("82");
  expect(within(popover).getByText("9 / 20 left")).toBeTruthy();
  expect(within(popover).getAllByText(/Resets/)).toHaveLength(2);
  fireEvent.change(within(popover).getByRole("combobox", { name: "Account" }), {
    target: { value: "two" },
  });
  expect(frames()).toContainEqual({ type: "set_default_account", account: "two", hostId: "other" });
  fireEvent.keyDown(popover, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(usage);
  fireEvent.click(screen.getByRole("button", { name: "Snapshot" }));
  await waitFor(() => expect(screen.getByText("Snapshot saved: fixture.json")).toBeTruthy());
  expect(snapshot).toHaveBeenCalledWith(
    "debug/snapshot",
    expect.objectContaining({ method: "POST" }),
  );
});

it("keeps Workbench chrome and shared dialog rules inside the theme root", () => {
  boot((props) => (
    <>
      <style>{tokens + css}</style>
      <Titlebar
        {...props}
        primaryOpen
        secondaryOpen={false}
        menuOpen={false}
        onMenu={() => {}}
        onPalette={() => {}}
        onTogglePrimary={() => {}}
        onToggleSecondary={() => {}}
        onSearch={() => {}}
        shortcutsDisabled
      />
    </>
  ));
  render(
    <div>
      <div className="wb-titlebar" data-testid="other-title" />
      <div className="dialog-overlay" data-testid="other-overlay" />
    </div>,
  );
  const inside = screen.getByRole("banner");
  expect(getComputedStyle(inside).display).toBe("grid");
  expect(getComputedStyle(inside.closest(".wb-root")!).getPropertyValue("--titlebar-h")).toBe(
    "35px",
  );
  expect(getComputedStyle(screen.getByTestId("other-title")).display).toBe("block");
  expect(getComputedStyle(screen.getByTestId("other-overlay")).position).not.toBe("fixed");
  expect(css).not.toMatch(/gradient\(/);
});
