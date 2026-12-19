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
import { Sidebar, usePrimarySidebar } from "../src/themes/workbench/Sidebar";
import {
  StartStage,
  WorkspaceDialogs,
  type WorkspaceOperation,
} from "../src/themes/workbench/StartStage";
import { StatusBar } from "../src/themes/workbench/StatusBar";
import { Titlebar } from "../src/themes/workbench/Titlebar";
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

function Harness({ children }: { children: (props: ThemeProps) => ReactNode }) {
  const server = useServer();
  const { nav } = useNavigation(null);
  const { controllers, drafts } = useWorkspaceControllers(server, nav, true);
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

function Explorer({ view, ...props }: ThemeProps & { view: SidebarView }) {
  const [operation, setOperation] = useState<WorkspaceOperation | null>(null);
  return (
    <>
      <Sidebar
        {...props}
        view={view}
        open
        floating={false}
        onDismiss={() => {}}
        onRenameProject={(project) => setOperation({ kind: "rename-project", id: project.id })}
        onDeleteWorkspace={(workspace) =>
          setOperation({ kind: "delete-workspace", id: workspace.id })
        }
      />
      <WorkspaceDialogs
        {...props}
        operation={operation}
        onCloseOperation={() => setOperation(null)}
      />
    </>
  );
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
    const [view, setView] = useState<SidebarView>("workspaces");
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
  const aside = screen.getByRole("complementary", { name: "Workspaces" });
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

it("uses real project grouping, rename, archive, purge and delete actions", async () => {
  const link = { projectId: project.id, role: "worker" as const };
  const { frames } = boot((props) => <Explorer {...props} view="workspaces" />, {
    allWorkspaces: [
      lead(),
      workspace("worker", {
        name: "Protocol Worker",
        projectLink: link,
        hostId: "other",
        unread: 2,
      }),
      workspace("old", { projectLink: link, archivedAt: Date.now() }),
      workspace("draft", { name: "Scratch", hostId: "other", task: true, cwd: "" }),
    ],
    projects: [project],
    hash: "#/workspace/lead",
  });
  const projects = screen.getByRole("region", { name: "Projects" });
  const group = within(projects).getByRole("button", { name: "Atlas" });
  fireEvent.click(group);
  expect(within(projects).queryByRole("button", { name: "Protocol Worker" })).toBeNull();
  fireEvent.click(group);
  expect(
    within(projects)
      .getByRole("button", { name: "Protocol Worker" })
      .getAttribute("aria-description"),
  ).toContain("Worker, Build (other), online");
  expect(
    within(screen.getByRole("region", { name: "Conversations" })).getByText("Build (other)"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Archive Protocol Worker" }));
  expect(frames()).toContainEqual({ type: "archive_workspace", workspaceId: "worker" });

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
});

it("jumps from Board to a history hit on another host and restores the query on Back", async () => {
  const { receive, frames } = boot((props) => <Explorer {...props} view="search" />, {
    allWorkspaces: [lead(), workspace("history", { name: "Remote history", hostId: "other" })],
    projects: [project],
    hash: "#/project/atlas/board",
  });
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
  expect(input.value).toBe("");
  act(() => history.back());
  await waitFor(() => expect(location.hash).toBe("#/project/atlas/board"));
  await waitFor(() => expect(input.value).toBe("palette"));
});

it("starts conversations and workers on the right device, remembers models and reacts to an offline host", async () => {
  const { frames, receive } = boot((props) => <Explorer {...props} view="hosts" />, {
    allWorkspaces: [lead()],
    projects: [{ ...project, root: "", taskProject: true }],
    hash: "#/workspace/lead",
  });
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
    Array<string>(3).fill("rgb(119, 121, 125)"),
  );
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
