import "./loadThemes";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { render } from "./renderExpressive";
import { act, fireEvent } from "@testing-library/react";
import { Sidebar, type SidebarProps } from "../src/sidebar/Sidebar";
import { useDrawerSwipe } from "../src/ui/navigation/useDrawerSwipe";
import { startAppearance } from "../src/appearance";
import { Appearance } from "../src/workspace/Appearance";
import { useLongPress } from "../src/ui/useLongPress";
import activity from "../src/themes/bloom/activity.css?raw";
import { SystemStatusPanel } from "../src/sidebar/SystemStatusPanel";
import classic from "../src/styles.css?raw";
import drawer from "../src/themes/bloom/drawer.css?raw";
import bloom from "../src/themes/bloom/styles.css?raw";
import { PHONE } from "../src/viewport/viewport";

it("keeps the header avatars free of individual outer rings when the agent panel is open", () => {
  expect(bloom).not.toMatch(/\.agents-chip[^{]*\.agent-avatar\s*\{[^}]*box-shadow:\s*0 0 0/);
});

it("gives all four resets the same target, icon and disabled state in both appearance panels", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ theme: "bloom", night: false, size: 18 }),
    setItem: vi.fn(),
  });
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query === PHONE }),
  );
  const stop = startAppearance();
  try {
    const { getByLabelText, rerender } = render(<Appearance quick />);
    for (const quick of [true, false]) {
      rerender(<Appearance quick={quick} />);
      for (const field of ["color", "mode", "font", "font size"]) {
        const button = getByLabelText(`Reset ${field} to theme default`);
        expect(button.matches(":disabled")).toBe(["color", "font"].includes(field));
        expect(button.querySelector(":scope > svg")).not.toBeNull();
      }
    }
    const resets = bloom.slice(
      bloom.indexOf(".appearance-field .appearance-reset,"),
      bloom.indexOf(".ui-overlay {"),
    );
    expect(resets).toContain(".bloom-mode button:not([aria-pressed])");
    expect(resets).toContain(".bloom-colors button:not([aria-pressed])");
    expect(resets).toMatch(/width: 40px;\s*height: 40px/);
    expect(resets).toMatch(/> svg \{\s*width: 24px;\s*height: 24px/);
    expect(resets).toMatch(/&:disabled \{[^}]*opacity: 0\.38/);
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});

it("clips the Bloom title before it can overlap the device button in a narrow drawer", () => {
  expect(drawer).toMatch(/\.sidebar-title\s*\{[^}]*overflow: hidden;\s*text-overflow: ellipsis;/);
});

function props(): SidebarProps {
  const base = {
    project: "sample",
    hostId: "local",
    cwd: "/sample",
    git: { branch: "fix/layout", dirty: 1, ahead: 0, behind: 0 },
    pr: null,
    agents: [],
    messages: [],
    createdAt: 1,
  };
  const worker = {
    ...base,
    name: "Layout",
    id: "worker",
    projectLink: { projectId: "p", role: "worker" as const },
  };
  return {
    workspaces: [
      { ...base, name: "Lead", id: "lead", projectLink: { projectId: "p", role: "lead" } },
      { ...worker, unread: 7, awaitsUser: true },
      { ...worker, id: "old", name: "Old work", archivedAt: 5 },
    ],
    projects: [
      {
        id: "p",
        name: "Sample",
        root: "/sample",
        leadWorkspaceId: "lead",
        createdAt: 1,
        objectives: [],
      },
    ],
    activeWsId: "lead",
    connected: true,
    groupOverrides: {},
    finishedStatus: {},
    searchQuery: "",
    searchHits: null,
    accounts: ["Studio"],
    defaultAccount: null,
    systemStatus: null,
    onCloseDrawer: vi.fn(),
    onAppearance: vi.fn(),
    onSettings: vi.fn(),
    onCreate: vi.fn(),
    onCreateIn: vi.fn(),
    onReplayDemo: vi.fn(),
    onDebugSnapshot: vi.fn(),
    onDelete: vi.fn(),
    onDeleteProject: vi.fn(),
    onSelect: vi.fn(),
    onToggleGroup: vi.fn(),
    onSearchChange: vi.fn(),
    onJump: vi.fn(),
    onSetDefaultAccount: vi.fn(),
    onPurgeArchived: vi.fn(),
    onArchiveProject: vi.fn(),
    onRenameProject: vi.fn(),
  };
}

it("uses the Bloom devices glyph beside Settings and keeps the classic drawer icon", () => {
  const p = props();
  const onDevices = vi.fn();
  const { getByRole, rerender } = render(<Sidebar {...p} onDevices={onDevices} />);
  const button = getByRole("button", { name: "Devices" });
  expect(button.querySelector('svg.bloom-icon[aria-hidden="true"] path[d]')).not.toBeNull();
  fireEvent.click(button);
  expect(onDevices).toHaveBeenCalledOnce();
  rerender(<Sidebar {...p} onDevices={onDevices} onCloseDrawer={undefined} />);
  expect(button.querySelector(".bloom-icon")).toBeNull();
  expect(button.querySelector('svg[width="18"]')).not.toBeNull();
});

it("keeps appearance, settings, workspace creation, search and diagnostics distinct", () => {
  const p = props();
  const { getByTitle, getByLabelText, getByText, rerender, container } = render(<Sidebar {...p} />);
  expect(container.querySelector('[aria-label="Diagnostics"]')).toBeNull();
  expect(container.querySelectorAll(".drawer-diagnostics button")).toHaveLength(2);
  expect(container.querySelector(".drawer-tools")?.textContent).toContain("Replay");
  expect(container.querySelector(".drawer-tools")?.textContent).toContain("Layout");
  expect(drawer).not.toContain(".drawer-tools > button,");
  expect(drawer).not.toContain(".drawer-tools button,");
  expect(drawer).toMatch(/\.drawer-diagnostics button \{[^}]*width: auto;[^}]*min-height: 40px/);
  for (const [title, fn] of [
    ["Open appearance", p.onAppearance],
    ["Settings", p.onSettings],
    ["New workspace", p.onCreate],
    ["Close workspaces", p.onCloseDrawer],
    [/^Replay rendering/, p.onReplayDemo],
    [/^Save a layout/, p.onDebugSnapshot],
  ] as const) {
    fireEvent.click(getByTitle(title));
    expect(fn).toHaveBeenCalledOnce();
  }
  fireEvent.change(getByLabelText("Search messages"), { target: { value: "hello" } });
  expect(p.onSearchChange).toHaveBeenCalledWith("hello");
  rerender(
    <Sidebar
      {...p}
      searchQuery="hello"
      searchHits={[
        {
          workspaceId: "worker",
          workspaceName: "Layout",
          messageId: "m",
          timestamp: 5,
          snippet: "hello world",
        },
      ]}
    />,
  );
  fireEvent.click(getByText("hello world"));
  expect(p.onJump).toHaveBeenCalledWith("worker", "m");
  fireEvent.click(getByLabelText("Clear search"));
  expect(p.onSearchChange).toHaveBeenLastCalledWith("");
  rerender(<Sidebar {...p} onCloseDrawer={undefined} onAppearance={undefined} />);
  expect(
    container.querySelector(".drawer-create,.drawer-name,.drawer-tools,.drawer-arrow,.bloom-icon"),
  ).toBeNull();
});

it("keeps fold, rename, create, archive and workspace hold actions separate from session selection", () => {
  const p = props();
  const { getByText, getByLabelText, getByTitle, rerender, container } = render(<Sidebar {...p} />);
  expect(getByLabelText("Fold Sample").getAttribute("aria-expanded")).toBe("true");
  expect(
    container.querySelector(".ws-group-items > .task-item:first-child")?.textContent,
  ).toContain("Lead");
  expect(container.querySelector(".drawer-lead .task-delete")).toBeNull();
  fireEvent.click(getByText("Sample"));
  expect(p.onToggleGroup).toHaveBeenCalledWith("project:p", false);
  rerender(<Sidebar {...p} groupOverrides={{ "project:p": false }} />);
  expect(getByLabelText("Unfold Sample").getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".ws-group-count")?.textContent).toBe("1");
  rerender(<Sidebar {...p} />);
  expect(getByText("fix/layout").title).toBe("1 changed file");
  expect(
    container.querySelector(".drawer-rename,.ws-group-archive,.ws-group-project .task-delete"),
  ).toBeNull();
  expect(drawer).toMatch(
    /\.drawer-group-header \.ws-group-toggle \{[^}]*height: auto;[^}]*min-height: 48px/,
  );
  fireEvent.click(getByText("fix/layout"));
  expect(p.onToggleGroup).toHaveBeenCalledTimes(2);
  fireEvent.contextMenu(getByLabelText("Fold Sample"));
  fireEvent.click(getByText("Rename"));
  const input = getByLabelText("Project name");
  fireEvent.change(input, { target: { value: "Renamed" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(p.onRenameProject).toHaveBeenCalledWith("p", "Renamed");
  fireEvent.click(getByTitle("New session in Sample"));
  expect(p.onCreateIn).toHaveBeenCalledWith("/sample");
  expect(p.onToggleGroup).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(getByLabelText("Fold Sample"), { key: "F10", shiftKey: true });
  fireEvent.click(getByText("Archive"));
  expect(p.onArchiveProject).toHaveBeenCalledWith("p");
  expect(getByText("7").closest(".task-item")?.textContent).toContain("your turn");
  fireEvent.click(getByText("Archived"));
  fireEvent.click(getByText("Clear"));
  expect(p.onPurgeArchived).toHaveBeenCalledWith("p");
  expect(container.querySelector(".task-delete")).toBeNull();
  rerender(
    <Sidebar
      {...p}
      workspaces={p.workspaces.map((w) => ({ ...w, unread: 0, awaitsUser: false }))}
    />,
  );
  expect(container.querySelector(".task-delete")).toBeNull();
  fireEvent.contextMenu(getByText("Old work"));
  expect(getByLabelText("Workspace actions for Old work")).toBeTruthy();
  expect(p.onDelete).not.toHaveBeenCalled();
  fireEvent.click(getByText("Delete"));
  expect(p.onDelete).not.toHaveBeenCalled();
  fireEvent.click(getByText("Delete workspace"));
  fireEvent.keyDown(getByText("Layout"), { key: "F10", shiftKey: true });
  expect(getByLabelText("Workspace actions for Layout")).toBeTruthy();
  fireEvent.click(getByText("Delete"));
  expect(p.onDelete).toHaveBeenCalledTimes(1);
  fireEvent.click(getByText("Delete workspace"));
  expect(p.onDelete).toHaveBeenNthCalledWith(1, "old");
  expect(p.onDelete).toHaveBeenNthCalledWith(2, "worker");
  fireEvent.contextMenu(getByText("Sample"));
  fireEvent.click(getByText("Delete"));
  expect(p.onDeleteProject).toHaveBeenCalledWith("p");
  expect(p.onSelect).not.toHaveBeenCalled();
  fireEvent.click(getByText("Layout"));
  expect(p.onSelect).toHaveBeenCalledWith("worker");
  fireEvent.click(getByText("Lead"));
  expect(p.onSelect).toHaveBeenLastCalledWith("lead");
  expect(drawer).toMatch(/\.task-hover \{[^}]*position: static;[^}]*pointer-events: auto/);
});

const devices: NonNullable<SidebarProps["hosts"]> = [
  { id: "local", label: "Windows", type: "local", connected: true },
  { id: "wsl", label: "Ubuntu", type: "remote", connected: true },
];
it.each([true, false])(
  "uses the original directory and host for identical paths across devices (Bloom %s)",
  (bloom) => {
    const p = props();
    const base = { ...p.workspaces[0], projectLink: undefined };
    p.workspaces = [
      base,
      { ...base, id: "other", hostId: "wsl" },
      { ...base, id: "root", hostId: "wsl", cwd: "/" },
    ];
    p.projects = [];
    p.hosts = devices;
    if (!bloom) p.onCloseDrawer = undefined;
    const { container, getByTitle, rerender } = render(<Sidebar {...p} />);
    const plus = (path: string, host: string) =>
      getByTitle("New workspace in " + path + " · " + host);
    for (const [id, label] of [
      ["local", "Windows"],
      ["wsl", "Ubuntu"],
    ]) {
      const add = plus("/sample", label + " · online");
      const header = add.closest(".ws-group-header")!;
      if (bloom) {
        expect(header.textContent).not.toContain(label);
        const toggle = header.querySelector(".ws-group-toggle")!;
        expect(toggle.getAttribute("aria-label")).toContain(label + " · online");
        fireEvent.keyDown(toggle, { key: "F10", shiftKey: true });
        const sheet = document.querySelector(".project-sheet")!;
        expect(sheet.querySelector(".sheet-device")?.textContent).toBe(label + " · online");
        expect(sheet.querySelector(".ui-scroll button")).toBeNull();
        fireEvent.keyDown(sheet, { key: "Escape" });
      } else {
        expect(header.querySelector(".task-meta")?.textContent).toBe(label + " · online");
      }
      expect(header.querySelector(".ws-group-label")?.textContent).toBe("sample");
      fireEvent.click(add);
      expect(p.onCreateIn).toHaveBeenLastCalledWith("/sample", id);
    }
    expect(
      plus("/", "Ubuntu · online").closest(".ws-group-header")?.querySelector(".ws-group-label")
        ?.textContent,
    ).toBe("/");
    expect(container.innerHTML).not.toContain('["wsl","/sample"]');
    expect(p.onToggleGroup).not.toHaveBeenCalled();
    expect(p.onSelect).not.toHaveBeenCalled();
    rerender(<Sidebar {...p} hosts={[devices[1]]} />);
    fireEvent.click(plus("/sample", "local · offline"));
    expect(p.onCreateIn).toHaveBeenLastCalledWith("/sample", "local");
    rerender(<Sidebar {...p} hosts={devices.map((h) => ({ ...h, label: "Desktop" }))} />);
    expect(plus("/sample", "local · online")).toBeTruthy();
    expect(plus("/sample", "wsl · online")).toBeTruthy();
  },
);

it.each([true, false])(
  "labels same-name projects and creates on the project device even with remote workers (Bloom %s)",
  (bloom) => {
    const p = props();
    if (!bloom) p.onCloseDrawer = undefined;
    p.hosts = devices;
    const project = p.projects![0];
    p.projects = [
      { ...project, hostId: "wsl" },
      { ...project, id: "other", hostId: "local", leadWorkspaceId: "otherLead" },
    ];
    p.workspaces = [
      { ...p.workspaces[1], cwd: "C:/tasks/layout" },
      { ...p.workspaces[0], id: "otherLead", projectLink: { projectId: "other", role: "lead" } },
    ];
    p.activeWsId = "worker";
    const { getByTitle, getByText, rerender } = render(<Sidebar {...p} />);
    const plus = (host: string) => getByTitle("New session in Sample · " + host);
    const remote = plus("Ubuntu · online");
    const header = remote.closest(".ws-group-header")!;
    const row = getByText("Layout").closest(".task-item")!;
    if (bloom) {
      expect(header.textContent).not.toContain("Ubuntu");
      expect(header.querySelector(".ws-group-branch")?.textContent).toBe("fix/layout");
      expect(row.textContent).not.toContain("Windows");
      expect(
        row.querySelector(".task-name-text .clip + .drawer-device")?.getAttribute("aria-label"),
      ).toBe("Windows · online");
      fireEvent.contextMenu(row);
      expect(document.querySelector(".sheet-device")?.textContent).toBe("Windows · online");
      fireEvent.keyDown(document.querySelector(".project-sheet")!, { key: "Escape" });
    } else {
      expect(header.textContent).toContain("Ubuntu · online");
      expect(row.textContent).toContain("Windows · online");
      expect(row.querySelector(".drawer-device")).toBeNull();
    }
    fireEvent.click(remote);
    expect(p.onCreateIn).toHaveBeenCalledExactlyOnceWith("/sample", "wsl");
    fireEvent.click(plus("Windows · online"));
    expect(p.onCreateIn).toHaveBeenLastCalledWith("/sample", "local");
    if (bloom) {
      fireEvent.contextMenu(header.querySelector(".ws-group-toggle")!);
      expect(document.querySelector(".sheet-device")?.textContent).toBe("Ubuntu · online");
    }
    rerender(
      <Sidebar {...p} hosts={devices.map((h) => ({ ...h, connected: h.id === "local" }))} />,
    );
    if (bloom) {
      expect(document.querySelector(".sheet-device")?.textContent).toBe("Ubuntu · offline");
      fireEvent.keyDown(document.querySelector(".project-sheet")!, { key: "Escape" });
    }
    fireEvent.click(plus("Ubuntu · offline"));
    expect(p.onCreateIn).toHaveBeenLastCalledWith("/sample", "wsl");
    expect(p.onSelect).not.toHaveBeenCalled();
  },
);

it("hides clouds on both devices when each worker runs alongside its own project", () => {
  const p = props();
  const [lead, worker] = p.workspaces;
  const project = p.projects![0];
  const { container, getByText, rerender } = render(<Sidebar {...p} hosts={[devices[0]]} />);
  expect(container.querySelector(".drawer-device")).toBeNull();
  p.hosts = devices;
  p.projects = [
    { ...project, hostId: "local" },
    { ...project, id: "linux", name: "Docs", hostId: "wsl", leadWorkspaceId: "linux-lead" },
  ];
  p.workspaces = [
    lead,
    worker,
    {
      ...lead,
      id: "linux-lead",
      name: "Docs lead",
      hostId: "wsl",
      projectLink: { projectId: "linux", role: "lead" },
    },
    {
      ...worker,
      id: "linux-worker",
      name: "Proofread",
      hostId: "wsl",
      projectLink: { projectId: "linux", role: "worker" },
    },
  ];
  rerender(<Sidebar {...p} groupOverrides={{ "project:linux": true }} />);
  expect(getByText("Layout")).toBeTruthy();
  expect(getByText("Proofread")).toBeTruthy();
  expect(container.querySelector(".drawer-device, .task-meta")).toBeNull();
  fireEvent.contextMenu(getByText("Proofread"));
  expect(document.querySelector(".sheet-device")?.textContent).toBe("Ubuntu · online");
});

it("uses one cloud directly after each cross-device worker name, including archived ones", () => {
  const p = props();
  const [lead, worker, old] = p.workspaces;
  p.hosts = [...devices, { ...devices[1], id: "lab", label: "Lab" }];
  p.workspaces = [
    { ...lead, git: null },
    worker,
    { ...worker, id: "remote", name: "Remote", hostId: "wsl" },
    { ...worker, id: "lab", name: "Lab worker", hostId: "lab" },
    { ...old, hostId: "wsl" },
  ];
  const { container, getByText, rerender } = render(<Sidebar {...p} />);
  expect(container.querySelector(".drawer-details")).toBeNull();
  expect(drawer).toMatch(/\.task-hover \.task-time \{[^}]*margin-inline-start: 7px/);
  const mark = (name: string) => {
    const label = getByText(name);
    const cloud = label.closest(".task-item")!.querySelector(".drawer-device");
    if (cloud) {
      expect(label.matches(".task-name-text > .clip")).toBe(true);
      expect(cloud.previousElementSibling).toBe(label);
    }
    return cloud;
  };
  expect(mark("Lead")).toBeNull();
  expect(mark("Layout")).toBeNull();
  expect(container.querySelectorAll(".drawer-device")).toHaveLength(2);
  const remote = mark("Remote")!;
  expect(remote.textContent).toBe("");
  expect(remote.getAttribute("aria-label")).toBe("Ubuntu · online");
  expect(remote.closest(".task-item")!.querySelector(".unread-badge")?.textContent).toBe("7");
  expect(mark("Lab worker")?.querySelector("path")?.getAttribute("d")).toBe(
    remote.querySelector("path")!.getAttribute("d"),
  );
  fireEvent.click(getByText("Archived"));
  expect(mark("Old work")?.getAttribute("aria-label")).toBe("Ubuntu · online");
  expect(container.querySelector(".task-meta")).toBeNull();
  const shape = remote.querySelector("path")!.getAttribute("d");
  rerender(<Sidebar {...p} hosts={[devices[0]]} />);
  expect(mark("Remote")?.querySelector("path")?.getAttribute("d")).toBe(shape);
  expect(mark("Remote")?.getAttribute("aria-label")).toBe("wsl · offline");
  fireEvent.contextMenu(getByText("Layout"));
  expect(document.querySelector(".sheet-device")?.textContent).toBe("Windows · online");
});

it.each([undefined, 5])(
  "compares the cloud to the lead even if the project device differs (archived %s)",
  (archivedAt) => {
    const p = props();
    const [lead, worker, old] = p.workspaces;
    p.hosts = devices;
    p.projects = [{ ...p.projects![0], hostId: "local" }];
    p.workspaces = [
      { ...lead, archivedAt, hostId: "wsl" },
      worker,
      { ...worker, id: "same", name: "Same as lead", hostId: "wsl" },
      old,
      { ...old, id: "same-old", name: "Same archived", hostId: "wsl" },
    ];
    const { getByText, getByTitle, container } = render(<Sidebar {...p} />);
    fireEvent.click(container.querySelector(".ws-archive-toggle")!);
    const cloud = (name: string) =>
      getByText(name).closest(".task-item")!.querySelector(".drawer-device");
    for (const name of ["Layout", "Old work"]) {
      expect(cloud(name)?.getAttribute("aria-label")).toBe("Windows · online");
      expect(cloud(name)?.previousElementSibling).toBe(getByText(name));
    }
    for (const name of ["Lead", "Same as lead", "Same archived"]) expect(cloud(name)).toBeNull();
    fireEvent.click(getByTitle("New session in Sample · Windows · online"));
    expect(p.onCreateIn).toHaveBeenCalledWith("/sample", "local");
  },
);

it("uses an archived lead before falling back to local for a legacy project without a device", () => {
  const p = props();
  p.hosts = devices;
  const [lead, worker] = p.workspaces;
  p.workspaces = [{ ...lead, archivedAt: 1, hostId: "wsl" }, worker];
  const { getByTitle, rerender } = render(<Sidebar {...p} />);
  fireEvent.click(getByTitle("New session in Sample · Ubuntu · online"));
  expect(p.onCreateIn).toHaveBeenCalledWith("/sample", "wsl");
  rerender(<Sidebar {...p} workspaces={[{ ...worker, hostId: "wsl" }]} />);
  fireEvent.click(getByTitle("New session in Sample · Windows · online"));
  expect(p.onCreateIn).toHaveBeenLastCalledWith("/sample", "local");
});

it("shares the project group layout with ordinary folders without exposing project actions", () => {
  const p = props();
  const ws = {
    ...p.workspaces[0],
    name: "Rendering preview",
    id: "preview",
    cwd: "/sample/examples",
    projectLink: undefined,
    git: { branch: "demo/render-review", dirty: 0, ahead: 0, behind: 0 },
  };
  p.workspaces = [...p.workspaces, ws];
  p.activeWsId = ws.id;
  p.groupOverrides = { "project:p": true };
  const { container, getByLabelText, getByTitle, getByText, rerender } = render(<Sidebar {...p} />);
  expect(container.querySelectorAll(".drawer-group > .drawer-group-header")).toHaveLength(2);
  const button = getByLabelText("Fold examples");
  const folder = button.closest(".drawer-group")!;
  expect(button.querySelector(".drawer-group-mark svg")).toBeTruthy();
  expect(button.querySelector(".ws-group-branch")?.textContent).toBe(ws.git.branch);
  expect(button.querySelector(".drawer-arrow,.events-toggle")).toBeNull();
  expect(folder.querySelector(".ws-group-project")).toBeNull();
  expect(folder.querySelector(".drawer-sessions .task-item.active")?.textContent).toContain(
    ws.name,
  );
  fireEvent.contextMenu(button);
  fireEvent.keyDown(button, { key: "F10", shiftKey: true });
  expect(document.querySelector(".project-sheet")).toBeNull();
  fireEvent.click(getByTitle("New workspace in /sample/examples"));
  expect(p.onCreateIn).toHaveBeenCalledWith(ws.cwd);
  expect(p.onToggleGroup).not.toHaveBeenCalled();
  fireEvent.click(getByText(ws.name));
  expect(p.onSelect).toHaveBeenCalledWith(ws.id);
  fireEvent.click(button);
  expect(p.onToggleGroup).toHaveBeenCalledWith(ws.cwd, false);
  rerender(<Sidebar {...p} groupOverrides={{ [ws.cwd]: false }} />);
  expect(getByLabelText("Unfold examples").getAttribute("aria-expanded")).toBe("false");
  expect(folder.querySelector(".drawer-sessions")!.hasAttribute("inert")).toBe(true);
  expect(folder.querySelector(".ws-group-count")?.textContent).toBe("1");
});

it("wraps the project sessions without an arrow and reverses a fold, respecting reduced motion", () => {
  vi.useFakeTimers();
  let reduce = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !reduce && query.includes("no-preference"),
  }));
  try {
    const p = props();
    const { getByLabelText, getByText, rerender, container } = render(<Sidebar {...p} />);
    const project = container.querySelector(".drawer-group")!;
    const sessions = project.querySelector(".drawer-sessions")!;
    const folded = <Sidebar {...p} groupOverrides={{ "project:p": false }} />;
    expect(project.getAttribute("data-surface")).toBe("smooth");
    expect(getByLabelText("Fold Sample").getAttribute("data-surface")).toBe("smooth");
    expect(getByText("Layout").closest(".task-item")?.getAttribute("data-surface")).toBe("smooth");
    expect(drawer).toContain("--session-edge: calc(var(--group-radius) - var(--group-inset))");
    expect(drawer).toContain("border-radius: 20px 20px var(--session-edge) var(--session-edge)");
    expect(drawer).toMatch(
      /\.drawer-sessions \.ws-group-items > :is\(\.task-item, \.ws-archive-toggle\) \{\s*border-radius: 4px;/,
    );
    expect(drawer).toContain("border-start-start-radius: inherit");
    expect(drawer).toContain("border-end-end-radius: inherit");
    expect(project.getAttribute("data-expanded")).toBe("true");
    expect(project.querySelector(".ws-group-project :is(.drawer-arrow,.events-toggle)")).toBeNull();
    expect(sessions.contains(getByText("Lead"))).toBe(true);
    expect(sessions.contains(getByText("Layout"))).toBe(true);
    fireEvent.click(getByLabelText("Fold Sample").querySelector(".drawer-group-mark svg")!);
    rerender(folded);
    expect(project.getAttribute("data-expanded")).toBe("false");
    expect(sessions.hasAttribute("inert")).toBe(true);
    expect(sessions.childElementCount).toBe(1);
    fireEvent.click(getByLabelText("Unfold Sample"));
    rerender(<Sidebar {...p} />);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(sessions.hasAttribute("inert")).toBe(false);
    expect(sessions.contains(getByText("Layout"))).toBe(true);
    fireEvent.click(getByText("Sample"));
    rerender(folded);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(sessions.childElementCount).toBe(0);
    reduce = true;
    rerender(<Sidebar {...p} />);
    fireEvent.click(getByText("Sample"));
    rerender(folded);
    expect(sessions.childElementCount).toBe(0);
    expect(p.onSelect).not.toHaveBeenCalled();
    expect(drawer).toMatch(
      /prefers-reduced-motion: no-preference[^]+?\.drawer-sessions \{\s*transition:[^}]*grid-template-rows/,
    );
    expect(drawer).toContain("background: var(--child-tint)");
    expect(drawer).toContain(
      ".drawer-group-header:has(.ws-group-toggle:is(:active, :focus-visible))",
    );
    expect(drawer).toMatch(/\.drawer-group-header \.drawer-group-mark \{[^}]*place-items: center/);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("opens reporting only on a Bloom worker and requires a separate press after the hold", () => {
  vi.useFakeTimers();
  try {
    const p = props();
    p.onSetReporting = vi.fn();
    const { getByText, getByRole, queryByRole, rerender } = render(<Sidebar {...p} />);
    const row = getByText("Layout").closest(".task-item")!;
    fireEvent.pointerDown(row, { button: 0, isPrimary: true, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(520);
    });
    expect(getByRole("dialog").querySelector(".sheet-directory")?.textContent).toBe("/sample");
    const report = getByRole("switch", { name: "Report to lead" }) as HTMLButtonElement;
    expect(report.getAttribute("aria-checked")).toBe("true");
    expect(report.textContent).toContain("clears queued requests");
    fireEvent.pointerUp(report);
    fireEvent.click(report, { detail: 1 });
    fireEvent.pointerDown(report);
    fireEvent.pointerCancel(report);
    fireEvent.click(report, { detail: 1 });
    expect(p.onSetReporting).not.toHaveBeenCalled();
    const label = getByText("Report to lead");
    fireEvent.pointerDown(label);
    fireEvent.pointerUp(label);
    fireEvent.click(label, { detail: 1 });
    expect(p.onSetReporting).toHaveBeenCalledExactlyOnceWith("worker", false);
    expect(p.onSelect).not.toHaveBeenCalled();
    expect(p.onDelete).not.toHaveBeenCalled();
    rerender(<Sidebar {...p} connected={false} />);
    expect(report.disabled).toBe(true);
    fireEvent.click(report);
    expect(p.onSetReporting).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(report, { key: "Escape" });
    expect(document.activeElement).toBe(row);
    fireEvent.contextMenu(getByText("Lead"));
    expect(queryByRole("switch")).toBeNull();
    fireEvent.keyDown(getByRole("dialog", { name: "Workspace actions for Lead" }), {
      key: "Escape",
    });
    fireEvent.contextMenu(getByText("Sample"));
    expect(getByRole("dialog", { name: "Project actions for Sample" })).toBeTruthy();
    expect(queryByRole("switch")).toBeNull();
    fireEvent.keyDown(getByRole("dialog"), { key: "Escape" });
    const plain = {
      ...p.workspaces[0],
      name: "Plain session",
      id: "plain",
      projectLink: undefined,
    };
    rerender(<Sidebar {...p} activeWsId={plain.id} workspaces={[plain]} />);
    fireEvent.contextMenu(getByText("Plain session"));
    expect(getByRole("dialog", { name: "Workspace actions for Plain session" })).toBeTruthy();
    expect(queryByRole("switch")).toBeNull();
    expect(drawer).toContain(".drawer-report-track");
    expect(drawer).toContain('&[aria-checked="true"] .drawer-report-track');
  } finally {
    vi.useRealTimers();
  }
});

it("aligns the device subtitle with the handle and allows long host names in all three Bloom sheets", () => {
  const p = props();
  const workerDir = "D:\\Work trees\\布局-" + "long".repeat(40);
  p.workspaces[1].cwd = workerDir;
  const host = "lab-" + "longname".repeat(10);
  p.hosts = [
    { id: "local", label: host, connected: true, type: "local" },
    { id: "wsl", label: "Ubuntu", connected: false, type: "remote" },
  ];
  p.workspaces.push({
    ...p.workspaces[0],
    projectLink: undefined,
    id: "plain",
    hostId: "wsl",
    cwd: "/extra",
    name: "Plain",
  });
  const { getByText, getByRole } = render(<Sidebar {...p} />);
  for (const [label, scope, device] of [
    ["Sample", "Project", host + " · online"],
    ["Layout", "Workspace", host + " · online"],
    ["extra", "Folder", "Ubuntu · offline"],
  ]) {
    fireEvent.contextMenu(getByText(label));
    const dialog = getByRole("dialog", { name: scope + " actions for " + label });
    expect(dialog.querySelector(".sheet-directory")?.textContent).toBe(
      scope === "Workspace" ? workerDir : scope === "Folder" ? "/extra" : "/sample",
    );
    expect(dialog.querySelector(".ui-handle + .ui-scroll > .sheet-device")?.textContent).toBe(
      device,
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
  }
  expect(drawer).toMatch(
    /\.project-sheet :is\(\.ui-handle, \.sheet-device, \.sheet-directory\) \{[^}]*padding-inline: 3px;[^}]*overflow-wrap: anywhere/,
  );
  expect(drawer).toMatch(
    /&:has\(> :is\(\.sheet-device, \.sheet-directory\)\) \{[^}]*border-radius: 0 0 22px 22px/,
  );
  expect(drawer).toMatch(/\.project-sheet \.sheet-directory \{[^}]*user-select: text/);
});

it("keeps both wrap heights in one grid cell while the Report thumb and description follow the worker", () => {
  const p = props();
  p.onSetReporting = vi.fn();
  const { getByRole, getByText, rerender } = render(<Sidebar {...p} />);
  fireEvent.contextMenu(getByText("Layout"));
  const toggle = getByRole("switch", { name: "Report to lead" });
  const track = toggle.querySelector(".drawer-report-track")!;
  const hints = toggle.querySelectorAll(".drawer-report-label small");
  expect(hints).toHaveLength(2);
  const check = (reports: boolean) => {
    expect(getByRole("switch")).toBe(toggle);
    expect(toggle.querySelector(".drawer-report-track")).toBe(track);
    expect(toggle.getAttribute("aria-checked")).toBe(String(reports));
    const visible = hints[reports ? 0 : 1];
    expect(visible.textContent).toContain(reports ? "clears queued requests" : "receive updates");
    expect(toggle.getAttribute("aria-description")).toBe(visible.textContent);
    expect(toggle.querySelector('small[aria-hidden="false"]')).toBe(visible);
    expect(toggle.querySelector('small[aria-hidden="true"]')).toBe(hints[reports ? 1 : 0]);
  };
  check(true);
  for (const unreported of [true, false]) {
    fireEvent.click(toggle);
    expect(p.onSetReporting).toHaveBeenLastCalledWith("worker", !unreported);
    check(unreported);
    const workspaces = p.workspaces.map((w) =>
      w.id === "worker" && w.projectLink
        ? { ...w, projectLink: { ...w.projectLink, unreported } }
        : w,
    );
    rerender(<Sidebar {...p} workspaces={workspaces} />);
    check(!unreported);
  }
  expect(drawer).toMatch(/\.project-sheet \.ui-scroll button\.drawer-report \{[^}]*scale: 1/);
  expect(drawer).toMatch(/\.drawer-report-label \{[^}]*display: grid;[^}]*overflow-wrap: anywhere/);
  expect(drawer).toMatch(/small \{[^}]*grid-area: 2 \/ 1;[^}]*aria-hidden="true"[^}]*opacity: 0/);
  expect(drawer).toMatch(
    /prefers-reduced-motion: no-preference\) \{\s*small \{[^]+?\.drawer-report-track::before \{[^}]*translate 260ms/,
  );
});

it("offers archive or restore on workspace hold, blocks busy archives and keeps delete a separate confirmation", () => {
  vi.useFakeTimers();
  try {
    const p = props();
    p.onArchiveWorkspace = vi.fn();
    p.onRestoreWorkspace = vi.fn();
    const { getByText, getByRole, getByLabelText, queryByText, container, rerender } = render(
      <Sidebar {...p} />,
    );
    const worker = getByText("Layout").closest(".task-item")!;
    fireEvent.pointerDown(worker, { button: 0, isPrimary: true, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(520);
    });
    const menu = getByLabelText("Workspace actions for Layout");
    expect(queryByText("Rename")).toBeNull();
    expect(queryByText("Restore")).toBeNull();
    const remove = getByText("Delete");
    fireEvent.pointerUp(remove);
    fireEvent.click(remove, { detail: 1 });
    expect(queryByText("Delete workspace")).toBeNull();
    expect(getByRole("dialog")).toBe(menu);
    fireEvent.click(getByText("Archive"));
    expect(p.onArchiveWorkspace).toHaveBeenCalledExactlyOnceWith("worker");
    fireEvent.click(getByText("Archived"));
    fireEvent.contextMenu(getByText("Old work"));
    expect(getByRole("dialog").querySelector(".sheet-directory")?.textContent).toBe("/sample");
    expect(queryByText("Archive")).toBeNull();
    fireEvent.click(getByText("Restore"));
    expect(p.onRestoreWorkspace).toHaveBeenCalledExactlyOnceWith("old");
    fireEvent.contextMenu(getByText("Lead"));
    const leadSheet = getByRole("dialog", { name: "Workspace actions for Lead" });
    expect(leadSheet.querySelector(".sheet-directory")?.textContent).toBe("/sample");
    expect(leadSheet.querySelector(".ui-scroll button")).toBeNull();
    fireEvent.keyDown(leadSheet, { key: "Escape" });
    expect(document.querySelector(".project-sheet")).toBeNull();
    fireEvent.keyDown(worker, { key: "ContextMenu" });
    fireEvent.click(getByText("Delete"));
    expect(document.querySelector(".project-sheet")).toBeNull();
    expect(document.querySelector(".dialog-confirm")?.textContent).toContain("Layout");
    fireEvent.click(getByText("Cancel"));
    expect(document.activeElement).toBe(worker);
    expect(p.onDelete).not.toHaveBeenCalled();
    expect(p.onSelect).not.toHaveBeenCalled();
    const agent = {
      id: "a",
      name: "Iris",
      model: "m",
      avatar: "I",
      color: "#222",
      isDefault: true,
      busy: true,
    };
    rerender(<Sidebar {...p} workspaces={p.workspaces.map((w) => ({ ...w, agents: [agent] }))} />);
    fireEvent.contextMenu(getByText("Layout"));
    const archive = getByRole("button", { name: "Archive" }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    fireEvent.click(archive);
    expect(p.onArchiveWorkspace).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(getByRole("dialog"), { key: "Escape" });
    rerender(<Sidebar {...p} onArchiveWorkspace={undefined} onRestoreWorkspace={undefined} />);
    fireEvent.contextMenu(getByText("Layout"));
    expect(queryByText("Archive")).toBeNull();
    expect(queryByText("Rename")).toBeNull();
    expect(getByText("Delete")).toBeTruthy();
    expect(container.querySelector(".task-item button")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the only lead reachable when live or archived and restores the project from its sheet", () => {
  const p = props();
  p.activeWsId = null;
  p.groupOverrides = { "project:p": true };
  p.workspaces = [
    {
      ...p.workspaces[0],
      unread: 3,
      agents: [
        {
          id: "a",
          name: "Iris",
          model: "model",
          color: "#222",
          avatar: "I",
          isDefault: true,
          busy: true,
        },
      ],
    },
  ];
  p.onRestoreProject = vi.fn();
  const { container, getByText, getByRole, queryByText, getByLabelText, rerender } = render(
    <Sidebar {...p} />,
  );
  const lead = getByText("Lead").closest(".task-item")!;
  expect(lead.querySelector(".task-status.running")).toBeTruthy();
  expect(getByText("3").closest(".task-item")).toBe(lead);
  fireEvent.keyDown(lead, { key: "Enter" });
  expect(p.onSelect).toHaveBeenCalledWith("lead");
  fireEvent.click(getByLabelText("Fold Sample").querySelector("svg")!);
  expect(p.onToggleGroup).toHaveBeenCalledWith("project:p", false);
  rerender(<Sidebar {...p} groupOverrides={{ "project:p": false }} />);
  expect(queryByText("Lead")).toBeNull();
  expect(getByText("3").closest(".ws-group-project")).toBeTruthy();
  fireEvent.click(getByLabelText("Unfold Sample"));
  expect(p.onToggleGroup).toHaveBeenLastCalledWith("project:p", true);
  rerender(
    <Sidebar
      {...p}
      workspaces={[{ ...p.workspaces[0], archivedAt: 3 }]}
      projects={[{ ...p.projects![0], archivedAt: 3 }]}
    />,
  );
  fireEvent.click(getByText("Archived projects"));
  expect(container.querySelector(".drawer-lead")?.textContent).toContain("Archived");
  expect(queryByText("Restore")).toBeNull();
  fireEvent.contextMenu(getByText("Sample"));
  expect(queryByText("Archive")).toBeNull();
  fireEvent.click(getByRole("button", { name: "Restore" }));
  expect(p.onRestoreProject).toHaveBeenCalledWith("p");
  expect(p.onSelect).toHaveBeenCalledTimes(1);
});

it("keeps unread and reply indicators in the close slot and never deletes a session from a notification", () => {
  const p = props();
  p.activeWsId = null;
  p.groupOverrides = { "project:p": true };
  p.workspaces = p.workspaces.slice(0, 2).map((w, i) => ({
    ...w,
    name: "Very long title ".repeat(8) + i,
    unread: i ? 123456 : 0,
    awaitsUser: true,
  }));
  const { container, getByLabelText, rerender } = render(<Sidebar {...p} />);
  const reply = getByLabelText("Waiting for your reply");
  expect(reply.closest(".drawer-lead .task-hover")).toBeTruthy();
  const badge = getByLabelText("123456 unread, Waiting for your reply");
  expect(badge.closest(".task-hover")).toBeTruthy();
  expect(badge.querySelector(".unread-badge")?.textContent).toBe("99+");
  expect(container.querySelector(".task-delete")).toBeNull();
  fireEvent.click(reply);
  fireEvent.click(badge);
  expect(p.onSelect).toHaveBeenNthCalledWith(1, "lead");
  expect(p.onSelect).toHaveBeenNthCalledWith(2, "worker");
  expect(p.onDelete).not.toHaveBeenCalled();
  rerender(<Sidebar {...p} activeWsId="worker" />);
  expect(container.querySelector(".task-delete")).toBeNull();
  rerender(
    <Sidebar
      {...p}
      activeWsId="worker"
      workspaces={p.workspaces.map((w) => ({ ...w, unread: 0 }))}
    />,
  );
  expect(container.querySelector(".task-hover .task-delete")).toBeNull();
  expect(drawer).toContain(".task-item .task-hover:not(:has(.drawer-notice))::after");
  expect(drawer).toMatch(/\.drawer-notice \{[^}]*width: 40px;[^}]*white-space: nowrap/);
  expect(drawer).toMatch(/\.task-name-text \{[^}]*flex-wrap: nowrap/);
});

it("shows the running agent's current activity in the project and session without replaying finished tools", () => {
  const p = props();
  const ws = p.workspaces[0];
  ws.agents = [
    {
      id: "a",
      name: "Iris",
      model: "m",
      color: "#222",
      avatar: "I",
      isDefault: true,
      state: "working",
    },
  ];
  const { container, rerender } = render(<Sidebar {...p} />);
  function check(name: string) {
    expect(
      container.querySelector(".drawer-name .bloom-activity")?.getAttribute("aria-label"),
    ).toBe(name);
    expect(
      container.querySelector(".task-status.running .bloom-activity")?.getAttribute("aria-label"),
    ).toBe(name);
  }
  check("Working");
  const msg = {
    id: "live",
    kind: "agent" as const,
    agentId: "a",
    content: "",
    timestamp: 1,
    status: "streaming" as const,
  };
  for (const [toolName, name] of [
    ["Read", "Reading"],
    ["apply_patch", "Writing"],
    ["Bash", "Running"],
  ]) {
    ws.messages = [
      {
        ...msg,
        events: [
          { kind: "tool_use", content: "", toolName },
          { kind: "tool_use", content: "", toolName: "Edit", resultLength: 0 },
        ],
      },
    ];
    rerender(<Sidebar {...p} workspaces={[...p.workspaces]} />);
    check(name);
  }
  ws.messages = [{ ...msg, liveThinking: "" }];
  rerender(<Sidebar {...p} workspaces={[...p.workspaces]} />);
  check("Thinking");
  ws.agents[0].state = "waiting";
  rerender(<Sidebar {...p} workspaces={[...p.workspaces]} />);
  check("Waiting");
  expect(activity).toContain("prefers-reduced-motion: no-preference");
  expect(drawer).toMatch(/\.drawer-name \.bloom-activity \{[^}]*margin-inline: auto 9px/);
});

it("vibrates once on hold, not on controls, short taps or aborted drags", () => {
  vi.useFakeTimers();
  const hold = vi.fn(),
    vibrate = vi.fn();
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { vibrate }));
  function Row() {
    const handlers = useLongPress(hold);
    return (
      <div {...handlers}>
        <button>Inner</button>
        <span data-no-hold>Code</span>
        <span>Hold</span>
      </div>
    );
  }
  try {
    const { getByText } = render(<Row />);
    for (const el of [getByText("Inner"), getByText("Code")]) {
      fireEvent.pointerDown(el, { isPrimary: true, pointerType: "touch" });
      fireEvent.contextMenu(el);
      vi.advanceTimersByTime(550);
    }
    const target = getByText("Hold");
    fireEvent.pointerDown(target, { isPrimary: true, pointerType: "touch" });
    fireEvent.pointerUp(target);
    fireEvent.pointerDown(target, { isPrimary: true, pointerType: "touch" });
    fireEvent.pointerCancel(target);
    vi.advanceTimersByTime(550);
    expect(vibrate).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    fireEvent.pointerDown(target, { isPrimary: true, pointerType: "touch" });
    vi.advanceTimersByTime(550);
    fireEvent.contextMenu(target);
    expect(vibrate).toHaveBeenCalledExactlyOnceWith(12);
    expect(hold).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("requires an intentional hold and a separate action press, never treating release as delete or toggle", () => {
  vi.useFakeTimers();
  try {
    const p = props();
    const { container, getByText, getByRole, queryByRole, getByLabelText } = render(
      <Sidebar {...p} />,
    );
    const row = getByLabelText("Fold Sample");
    const pointer = (type: string, el: Element = row, x = 60, y = 100) =>
      fireEvent(
        el,
        new MouseEvent("pointer" + type, { clientX: x, clientY: y, bubbles: true, button: 0 }),
      );
    const hold = () =>
      act(() => {
        vi.advanceTimersByTime(600);
      });
    for (const interrupt of [
      () => pointer("move", row, 90),
      () => pointer("move", row, 60, 131),
      () => pointer("cancel"),
      () => fireEvent.scroll(container.querySelector(".task-list")!),
      () => window.dispatchEvent(new Event("blur")),
      () => pointer("down", document.body),
    ]) {
      pointer("down");
      interrupt();
      hold();
      pointer("up");
      fireEvent.click(row, { detail: 1 });
      expect(queryByRole("dialog")).toBeNull();
      expect(p.onToggleGroup).not.toHaveBeenCalled();
    }
    pointer("down");
    pointer("up");
    fireEvent.click(row);
    hold();
    expect(queryByRole("dialog")).toBeNull();
    expect(p.onToggleGroup).toHaveBeenCalledTimes(1);
    container.querySelector<HTMLButtonElement>('[title="Close workspaces"]')!.focus();
    pointer("down", getByText("Sample"));
    row.focus();
    hold();
    const menu = getByRole("dialog", { name: "Project actions for Sample" });
    expect(menu.classList.contains("ui-sheet")).toBe(true);
    const backdrop = menu.parentElement!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop, { detail: 1 });
    expect(getByRole("dialog")).toBe(menu);
    const remove = getByText("Delete");
    pointer("up", remove);
    fireEvent.click(remove, { detail: 1 });
    fireEvent.click(row, { detail: 1 });
    expect(p.onDeleteProject).not.toHaveBeenCalled();
    expect(p.onToggleGroup).toHaveBeenCalledTimes(1);
    expect(p.onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(row);
    pointer("down");
    hold();
    pointer("up");
    const fresh = getByText("Delete");
    pointer("down", fresh);
    pointer("up", fresh);
    fireEvent.click(fresh, { detail: 1 });
    expect(p.onDeleteProject).toHaveBeenCalledExactlyOnceWith("p");
    expect(p.onDelete).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("leaves folder headers and non-Bloom lead shortcuts unchanged", () => {
  const p = props();
  const { container, getByText, rerender } = render(
    <Sidebar {...p} projects={[]} workspaces={[{ ...p.workspaces[0], projectLink: undefined }]} />,
  );
  fireEvent.contextMenu(getByText("sample"));
  expect(document.querySelector(".project-sheet")).toBeNull();
  fireEvent.click(getByText("sample"));
  expect(p.onToggleGroup).toHaveBeenCalledWith("/sample", false);
  rerender(<Sidebar {...p} onCloseDrawer={undefined} />);
  fireEvent.click(getByText("Sample"));
  expect(p.onSelect).toHaveBeenCalledWith("lead");
  expect(container.querySelector(".ws-group-project .task-delete")).toBeTruthy();
  expect(container.querySelector(".drawer-lead")).toBeNull();
});

it("keeps a one-row usage summary and discloses aligned account details on demand", () => {
  const p = props();
  const hour = { utilization: 0.125, resetsAt: 0 };
  const { getByLabelText, container } = render(
    <Sidebar
      {...p}
      systemStatus={{
        osName: "",
        osArch: "",
        cpuModel: "",
        cpuCores: 8,
        cpuUsage: 12,
        memTotal: 32 * 2 ** 30,
        memUsed: 16 * 2 ** 30,
        uptime: 1,
        hostname: "",
        quota: ["Studio", "Secondary account"].map((label) => ({
          label,
          fiveHour: hour,
          sevenDay: hour,
          fetchedAt: 0,
        })),
      }}
    />,
  );
  const details = container.querySelector("details.drawer-usage")!;
  expect(details.hasAttribute("open")).toBe(false);
  const summary = details.querySelector("summary")!;
  expect(Array.from(summary.querySelectorAll("strong"), (e) => e.textContent)).toEqual([
    "12%",
    "50%",
    "13%",
  ]);
  expect(summary.querySelectorAll(".usage-ring")).toHaveLength(3);
  fireEvent.click(summary);
  expect(details.hasAttribute("open")).toBe(true);
  fireEvent.change(getByLabelText("Account"), { target: { value: "Studio" } });
  expect(p.onSetDefaultAccount).toHaveBeenCalledWith("Studio");
  expect(Array.from(container.querySelectorAll(".status-label"), (el) => el.textContent)).toEqual([
    "CPU",
    "Mem",
    "Studio 5h",
    "Studio 7d",
    "Secondary account 5h",
    "Secondary account 7d",
  ]);
  expect(Array.from(container.querySelectorAll(".status-pct"), (el) => el.textContent)).toEqual([
    "12%",
    "50%",
    ...Array<string>(4).fill("13%"),
  ]);
  expect(summary.querySelector(".usage-memory")?.textContent).toBe("16.0 / 32.0 GB");
  expect(summary.querySelector(".usage-memory")?.getAttribute("title")).toBe("16.0 GB / 32.0 GB");
  expect(Array.from(details.querySelectorAll(".status-reset"), (el) => el.textContent)).toEqual(
    Array<string>(4).fill("Resets now"),
  );
  expect(drawer).toMatch(/\.usage-stat \{[^}]*display: flex;[^}]*align-items: center/);
  expect(drawer).toMatch(/\.usage-memory \{[^}]*margin-inline: 6px var\(--value\)/);
  expect(container.querySelectorAll(".status-item[data-long] .status-reset")).toHaveLength(2);
  expect(drawer).toContain("@media " + PHONE);
  expect(drawer).toContain("grid-template-columns: subgrid");
  expect(drawer).toMatch(/\.status-pct \{[^}]*white-space: nowrap/);
  expect(drawer).toMatch(
    /@container [^]+?\.status-item\[data-long\] \.status-label \{\s*text-wrap: balance/,
  );
  fireEvent.click(summary);
  expect(details.hasAttribute("open")).toBe(false);
});

it("unrolls the same value paths, reverses in flight, and follows live readings and drawer width", () => {
  const p = props();
  const listeners = new Map<Element, (width: number) => void>();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private draw: (entries: { contentRect: { width: number } }[]) => void) {}
      observe(el: Element) {
        listeners.set(el, (width) => this.draw([{ contentRect: { width } }]));
      }
      disconnect = disconnect;
    },
  );
  try {
    const status = {
      osName: "",
      osArch: "",
      cpuModel: "",
      cpuCores: 8,
      cpuUsage: 0,
      memTotal: 10,
      memUsed: 5,
      uptime: 1,
      hostname: "",
      quota: [
        {
          label: "Studio",
          fiveHour: { utilization: 0.14, resetsAt: 0 },
          sevenDay: { utilization: 0.91, resetsAt: 0 },
          fetchedAt: 0,
        },
      ],
    };
    const { container, rerender, unmount, getByText } = render(
      <Sidebar {...p} systemStatus={status} />,
    );
    const summary = container.querySelector("summary")!;
    const rings = Array.from(summary.querySelectorAll(".usage-ring"));
    const values = () => rings.map((el) => el.lastElementChild!.getAttribute("stroke-dasharray"));
    const renderWidth = (width: number, full = 148) =>
      rings.map((el) => {
        Object.defineProperty(el.parentElement, "clientWidth", { configurable: true, value: full });
        listeners.get(el)!(width);
        const path = el.lastElementChild!;
        expect(path.getAttribute("pathLength")).toBe("100");
        expect(path.getAttribute("d")).toBe(el.firstElementChild!.getAttribute("d"));
        return path.getAttribute("d");
      });
    expect(values()).toEqual(["0 100", "50 100", "91 100"]);
    expect(rings[0].lastElementChild!.getAttribute("opacity")).toBe("0");
    expect(rings[2].lastElementChild!.getAttribute("stroke")).toBe("var(--error)");
    const closed = renderWidth(26);
    fireEvent.click(summary);
    const half = renderWidth(87);
    expect(half[0]).toBe("M3 19 A10 10 0 0 1 13 9 H74 A10 10 0 0 1 84 19");
    expect(values()).toEqual(["0 100", "50 100", "91 100"]);
    renderWidth(116);
    fireEvent.click(summary);
    expect(renderWidth(87)).toEqual(half);
    expect(renderWidth(26)).toEqual(closed);
    fireEvent.click(summary);
    expect(renderWidth(148)).toEqual(Array<string>(3).fill("M3 14H145"));
    const scroller = container.querySelector(".usage-scroll")!;
    scroller.scrollTop = 47;
    rerender(<Sidebar {...p} systemStatus={{ ...status, cpuUsage: 100, memUsed: 3 }} />);
    expect(scroller.scrollTop).toBe(47);
    expect(summary.querySelector(".usage-ring")).toBe(rings[0]);
    expect(rings[0].lastElementChild!.getAttribute("d")).toBe("M3 14H145");
    expect(values()).toEqual(["100 100", "30 100", "91 100"]);
    expect(renderWidth(111.75, 112)).toEqual(Array<string>(3).fill("M3 14H108.75"));
    fireEvent.click(getByText("Replay"));
    fireEvent.click(getByText("Layout snapshot"));
    expect(p.onReplayDemo).toHaveBeenCalledOnce();
    expect(p.onDebugSnapshot).toHaveBeenCalledOnce();
    unmount();
    expect(disconnect.mock.calls.length).toBeGreaterThanOrEqual(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ranks all windows by unrounded usage above the pinned diagnostics", () => {
  const p = props();
  const period = (utilization: number) => ({ utilization, resetsAt: 0 });
  const status = {
    osName: "",
    osArch: "",
    cpuModel: "",
    cpuCores: 8,
    cpuUsage: 100,
    memTotal: 32 * 2 ** 30,
    memUsed: 800 * 2 ** 20,
    uptime: 1,
    hostname: "",
    quota: [
      { label: "Studio", fiveHour: period(0.651), sevenDay: period(0.99), fetchedAt: 0 },
      { label: "Weekly only", fiveHour: null, sevenDay: period(0.94), fetchedAt: 0 },
      {
        label: "Codex",
        source: "codex" as const,
        fiveHour: period(0.654),
        sevenDay: period(0.12),
        fetchedAt: 0,
      },
    ],
  };
  const { container, rerender } = render(<Sidebar {...p} systemStatus={status} />);
  const details = container.querySelector("details.drawer-usage")!;
  const toggle = details.querySelector(".usage-toggle")!;
  expect(toggle.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 24 24");
  expect(toggle.querySelector("path")?.getAttribute("stroke-linejoin")).toBe("round");
  expect(drawer).not.toMatch(/\.drawer-usage summary:active\s*\{[^}]*background/);
  expect(drawer).toMatch(/\.usage-details \{[^}]*justify-content: flex-end/);
  expect(drawer).toMatch(/\.drawer-usage::details-content \{[^}]*align-content: end/);
  expect(drawer).toMatch(/\.usage-plot \{[^}]*padding-block: 52px 0/);
  expect(drawer).not.toMatch(/\.drawer-usage\[open\] \.usage-toggle \{[^}]*bottom:/);
  const labels = () => Array.from(details.querySelectorAll(".usage-label"), (el) => el.textContent);
  expect(details.querySelector("summary .usage-peak .usage-label")?.textContent).toBe("Studio 7d");
  expect(details.querySelector(".usage-memory")?.textContent).toBe("800 MB / 32.0 GB");
  fireEvent.click(toggle);
  expect(details.hasAttribute("open")).toBe(true);
  expect(labels()).toEqual([
    "CPU",
    "Mem",
    "Studio 7d",
    "Weekly only 7d",
    "Codex 5h",
    "Studio 5h",
    "Codex 7d",
  ]);
  expect(details.querySelectorAll(".status-reset")).toHaveLength(5);
  expect(details.querySelectorAll(".status-bar")).toHaveLength(4);
  expect(drawer).toContain(".drawer-usage:is([open], section) .usage-stat .usage-label {");
  expect(drawer).not.toContain(".drawer-usage:is([open], section) .usage-label {");
  expect(drawer).toMatch(/\.system-status-grid \.status-bar \{[^}]*width: calc\(100% - 44px\)/);
  expect(details.querySelector(".system-status-grid + .default-account-row")).toBeTruthy();
  expect(details.querySelector(".usage-scroll + .drawer-diagnostics")).toBeTruthy();
  expect(drawer).toMatch(/\.usage-toggle \{[^}]*bottom: calc\(4px \+ var\(--usage-inset\)\)/);
  rerender(
    <Sidebar
      {...p}
      systemStatus={{ ...status, quota: status.quota.map((q) => ({ ...q, fiveHour: null })) }}
    />,
  );
  expect(labels()).toEqual(["CPU", "Mem", "Studio 7d", "Weekly only 7d", "Codex 7d"]);
  expect(details.querySelector(".usage-peak strong")?.textContent).toBe("99%");
  expect(details.querySelectorAll(".status-bar")).toHaveLength(2);
  expect(details.querySelector(".usage-toggle")).toBe(toggle);
  fireEvent.click(toggle);
  expect(details.hasAttribute("open")).toBe(false);
});

it("keeps credits and metrics legible in desktop and classic sidebars", () => {
  const panel = {
    accounts: [],
    defaultAccount: null,
    onSetDefault: vi.fn(),
    status: {
      metrics: { cpuUsage: 31, memTotal: 34567, memUsed: 16000 },
      quota: [
        {
          label: "Qoder CN",
          source: "qoder" as const,
          fiveHour: null,
          sevenDay: null,
          fetchedAt: 0,
          credits: { remaining: 1200, total: 1651, resetsAt: Date.now() + 445500000 },
        },
      ],
    },
  };
  const view = render(<SystemStatusPanel {...panel} tools={<span />} fixedUsage />);
  expect(
    view.container.querySelector("section.drawer-usage .usage-peak .credits-unit")?.textContent,
  ).toContain("Credits");
  expect(view.container.textContent).toContain("31%");
  expect(drawer).toContain("details.drawer-usage:not([open]) .usage-peak .credits-unit");
  view.rerender(<SystemStatusPanel {...panel} />);
  expect(view.container.querySelector("[data-credits] .status-pct")?.textContent).toContain(
    "1200 / 1651 Credits left",
  );
  expect(view.container.querySelector("[data-credits] .status-reset")).not.toBeNull();
  expect(classic).toMatch(
    /\.status-value\[data-credits\] \.status-pct\s*\{[^}]*white-space: normal/,
  );
});
it("compares credits before rounding, preserves ties and drops a missing Qoder quota", () => {
  const p = props();
  const codex = {
    label: "Codex",
    source: "codex" as const,
    fiveHour: { utilization: 0.651, resetsAt: 0 },
    sevenDay: null,
    fetchedAt: 0,
  };
  const qoder = {
    label: "Qoder CN",
    source: "qoder" as const,
    fiveHour: null,
    sevenDay: null,
    fetchedAt: 0,
  };
  const view = (remaining?: number) => (
    <Sidebar
      {...p}
      systemStatus={{
        quota: [
          codex,
          {
            ...qoder,
            credits: remaining === undefined ? undefined : { remaining, total: 1000, resetsAt: 0 },
          },
        ],
      }}
    />
  );
  const { container, rerender } = render(view(346));
  const details = container.querySelector("details.drawer-usage")!;
  const summary = details.querySelector("summary")!;
  const peak = () => summary.querySelector(".usage-peak .usage-label")?.textContent;
  expect(peak()).toBe("Qoder CN Credits");
  expect(summary.querySelectorAll(".usage-peak")).toHaveLength(1);
  fireEvent.click(summary);
  expect(details.querySelector(".credits-left")?.textContent).toBe("346 / 1000 left");
  expect(details.querySelectorAll(".status-reset")).toHaveLength(2);
  expect(details.querySelectorAll(".usage-label")).toHaveLength(2);
  rerender(view(349));
  expect(peak()).toBe("Codex 5h");
  expect(details.querySelector(".system-status-grid .credits-left")?.textContent).toBe(
    "349 / 1000 left",
  );
  rerender(view());
  expect(peak()).toBe("Codex 5h");
  expect(details.querySelectorAll(".usage-label")).toHaveLength(1);
  expect(details.querySelector(".credits-left")).toBeNull();
});

it("handles missing quota, empty pools, and reduced-motion disclosure without losing diagnostics", () => {
  const p = props();
  const status = {
    osName: "",
    osArch: "",
    cpuModel: "",
    cpuCores: 8,
    cpuUsage: 31,
    memTotal: 0,
    memUsed: 0,
    uptime: 1,
    hostname: "",
    quota: [],
  };
  Reflect.deleteProperty(status, "quota");
  const { container, rerender } = render(<Sidebar {...p} accounts={[]} systemStatus={status} />);
  const summary = container.querySelector("summary")!;
  expect(summary.querySelectorAll(".usage-ring")).toHaveLength(2);
  expect(summary.querySelector(".usage-plot[data-pair]")).toBeTruthy();
  fireEvent.click(summary);
  expect(container.querySelectorAll(".usage-details .drawer-diagnostics button")).toHaveLength(2);
  rerender(
    <Sidebar
      {...p}
      systemStatus={{
        ...status,
        quota: [{ label: "unavailable", fiveHour: null, sevenDay: null, fetchedAt: 0 }],
      }}
    />,
  );
  expect(summary.querySelectorAll(".usage-ring")).toHaveLength(2);
  expect(container.querySelector("details[open]")).toBeTruthy();
  expect(drawer).toMatch(
    /\.usage-scroll \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain/,
  );
  expect(drawer).toMatch(
    /prefers-reduced-motion: no-preference\) \{\s*\.drawer-usage::details-content \{[^}]*grid-template-rows var\(--unroll\)/,
  );
  expect(drawer).toMatch(/\.usage-ring \{[^}]*transition:[^}]*width var\(--unroll\)/);
  expect(drawer).not.toContain("bloom-usage-in");
  rerender(<Sidebar {...p} onCloseDrawer={undefined} systemStatus={status} />);
  expect(container.querySelector(".drawer-usage")).toBeNull();
  expect(container.querySelectorAll(".system-status-grid .status-bar")).toHaveLength(2);
});

it("resists near the edge and starts settling from the last drag frame, even on an immediate release", () => {
  const setOpen = vi.fn();
  function Harness() {
    const ref = useRef<HTMLDivElement>(null);
    useDrawerSwipe(ref, true, setOpen);
    return (
      <div ref={ref}>
        <div className="ui-drawer-scrim" />
        <aside className="sidebar" />
        <div className="messages">Text</div>
      </div>
    );
  }
  const { container, getByText } = render(<Harness />);
  const side = container.querySelector("aside")!;
  const scrim = container.querySelector<HTMLElement>(".ui-drawer-scrim")!;
  Object.defineProperty(side, "offsetWidth", { value: 320 });
  const positions: string[] = [];
  vi.spyOn(side, "getBoundingClientRect").mockImplementation(() => {
    positions.push(side.style.transform);
    if (positions.length === 1) expect(scrim.style.opacity).toBe("0.875");
    return new DOMRect();
  });
  const point = (clientX: number) => ({ identifier: 1, clientX, clientY: 50 });
  const text = getByText("Text");
  fireEvent.touchStart(text, { touches: [point(50)] });
  fireEvent.touchMove(text, { touches: [point(210)] });
  expect(side.style.transform).toBe("translateX(-160px)");
  fireEvent.touchMove(text, { touches: [point(370)] });
  expect(side.style.transform).toBe("translateX(-160px)");
  fireEvent.touchEnd(text, { touches: [] });
  expect(positions).toEqual(["translateX(-40px)"]);
  expect(setOpen).toHaveBeenCalledWith(true);
  fireEvent.touchStart(text, { touches: [point(50)] });
  fireEvent.touchMove(text, { touches: [point(70)] });
  fireEvent.touchEnd(text, { touches: [] });
  expect(positions).toEqual(["translateX(-40px)", "translateX(-300px)"]);
  expect(setOpen).toHaveBeenCalledOnce();
  expect(drawer).toMatch(/transition:\s+transform var\(--drawer-ease\),/);
  expect(drawer).toContain("content-visibility var(--drawer-ease) allow-discrete");
  expect(drawer).toContain("transition: opacity var(--drawer-ease)");
});

it("restricts the current-group-only add button rule to phone layouts", () => {
  expect(drawer).toMatch(
    /@media \(max-width: 768px\), \(max-height: 500px\) \{\s*\.ws-group-header:not\(\.current\) \.ws-group-add \{\s*display: none/,
  );
});
