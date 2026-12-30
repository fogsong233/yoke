import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { catalog } from "../src/core/catalog";
import { setLanguage } from "../src/i18n";
import { Projects } from "../src/panels/Projects";
import { Resources, useTreeHandles } from "../src/panels/Resources";
import { Sessions } from "../src/panels/Sessions";
import { TreeProvider } from "../src/panels/TreeProvider";
import type { HostInfo, Project, Workspace } from "../src/state/useServer";
import type { StudioProps } from "../src/studio/types";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const project: Project = {
  id: "p",
  name: "Design",
  root: "/repo",
  leadWorkspaceId: "lead",
  createdAt: 1,
  objectives: [],
};
const hosts: HostInfo[] = [
  { id: "local", label: "Station", type: "local", connected: true },
  { id: "remote", label: "Tablet", type: "remote", connected: true },
];
function session(id: string, overrides: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name: id,
    project: project.name,
    projectLink: { projectId: project.id, role: id === "lead" ? "lead" : "worker" },
    cwd: project.root,
    hostId: "local",
    agents: [],
    messages: [],
    createdAt: 1,
    ...overrides,
  };
}

it("switches projects inline or opens the remembered conversation in a new tab", () => {
  const groups = catalog(
    [
      session("lead"),
      session("review notes", { git: { branch: "main", dirty: 0, ahead: 0, behind: 0 } }),
    ],
    [project],
  );
  const active = groups[0];
  const pin = vi.fn();
  const open = vi.fn();
  const board = vi.fn();
  const start = vi.fn();
  const openTab = vi.spyOn(window, "open").mockReturnValue(null);
  const projects = {
    groups,
    active,
    pinned: [],
    recent: [],
    pin,
    destination: () => "review notes",
  };
  const view = (query?: string) => (
    <Projects {...{ projects, open, board, start, query }} connected />
  );
  const ui = render(view());
  const current = screen.getByRole("button", { name: "Design", current: true });
  expect(within(current).getByText("main")).toBeTruthy();
  fireEvent.click(current);
  expect(open).toHaveBeenCalledWith(active);
  fireEvent.click(current, { ctrlKey: true });
  fireEvent.click(current, { metaKey: true });
  fireEvent.click(screen.getByRole("button", { name: "Open Design in a new tab" }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(openTab).toHaveBeenCalledTimes(3);
  expect(openTab).toHaveBeenCalledWith(
    "#/workspace/review%20notes",
    "_blank",
    "noopener,noreferrer",
  );
  fireEvent.click(screen.getByRole("button", { name: "Pin Design" }));
  expect(pin).toHaveBeenCalledWith(active.key);
  fireEvent.click(screen.getByRole("button", { name: "New conversation in Design" }));
  expect(start).toHaveBeenCalledWith(project);
  fireEvent.click(screen.getByRole("button", { name: /Design board/i }));
  expect(board).toHaveBeenCalledWith(project.id);
  ui.rerender(view("other"));
  expect(screen.queryByRole("button", { name: "Design" })).toBeNull();
  ui.rerender(view("ESi"));
  expect(screen.getByRole("button", { name: "Design" })).toBeTruthy();
});

it("groups by local activity date, identifies the busy agent and keeps archived sessions separate", () => {
  const noon = new Date().setHours(12, 0, 0, 0);
  const archived = session("History", { archivedAt: 2 });
  const busy = session("review", {
    name: "Review",
    lastMessageAt: noon,
    unread: 2,
    agents: [
      {
        id: "a",
        name: "Ada",
        model: "test",
        avatar: "",
        color: "",
        isDefault: true,
        state: "working",
      },
    ],
    messages: [
      {
        id: "message",
        timestamp: noon,
        kind: "agent",
        agentId: "a",
        status: "streaming",
        content: "",
        events: [
          {
            kind: "tool_use",
            content: "",
            toolInput: { tool: "Edit", file_path: "C:\\work\\Layout.tsx" },
          },
        ],
      },
    ],
  });
  const idle = session("idle", {
    name: "Review",
    hostId: "remote",
    createdAt: new Date(noon).setHours(-12),
  });
  const [group] = catalog([busy, idle, session("lead"), archived], [project]);
  const archive = vi.fn(),
    restore = vi.fn(),
    open = vi.fn(),
    startDrag = vi.fn();
  const view = (query?: string) => (
    <Sessions {...{ group, hosts, archive, restore, open, startDrag, query }} selected="review" />
  );
  const ui = render(view());
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
    "Today",
    "Yesterday",
    "Earlier",
  ]);
  const current = screen.getByRole("button", { name: /Review\s*Station/, current: true });
  expect(within(current).getByText("Ada · Layout.tsx")).toBeTruthy();
  expect(within(current).getByLabelText("2 unread")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Review\s*Tablet/ }));
  expect(open).toHaveBeenCalledWith("idle");
  fireEvent.click(screen.getByRole("button", { name: "Archive workspace" }));
  expect(archive).toHaveBeenCalledWith("idle");
  const toggle = screen.getByRole("button", { name: /Archived/ });
  expect(screen.queryByText("History")).toBeNull();
  ui.rerender(view("History"));
  expect(screen.getByText("History")).toBeTruthy();
  expect(screen.queryByText("Review")).toBeNull();
  ui.rerender(view());
  expect(screen.queryByText("History")).toBeNull();
  const restored = screen.getByRole("button", { current: true });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: "Restore workspace" }));
  expect(restore).toHaveBeenCalledWith("History");
  expect(screen.getByRole("button", { current: true })).toBe(restored);
  act(() => setLanguage("zh-CN"));
  expect(screen.getByRole("heading", { name: "昨天" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /已归档/ }).getAttribute("aria-expanded")).toBe("true");
  act(() => setLanguage("en"));
});

it("keeps Files and Git Changes handles, folds, selections and refresh requests independent", async () => {
  const ws = session("lead", { git: { branch: "dev", dirty: 1, ahead: 0, behind: 0 } });
  const app = {
    server: {
      connected: true,
      connectionGeneration: 1,
      hosts,
      workspaces: [ws],
      worktrees: {},
      dirSuggestions: { dirs: [], prefix: "" },
    },
    controllers: {
      session: { activeProject: project, activeWs: ws, activeWsId: ws.id },
      inspector: { tasks: { sessions: [ws] } },
      tree: {},
    },
  } as unknown as StudioProps;
  const requests: string[] = [];
  vi.stubGlobal("fetch", (input: string) => {
    const url = new URL(input, location.href);
    const path = url.searchParams.get("path");
    requests.push(path ?? url.pathname);
    return Promise.resolve(
      Response.json(
        path
          ? {
              kind: "dir",
              path,
              truncated: false,
              entries: [
                path === "/repo"
                  ? { name: "src", dir: true, size: 0 }
                  : { name: "Layout.tsx", dir: false, size: 5 },
              ],
            }
          : {
              top: "/repo",
              branch: "dev",
              base: "main",
              against: "HEAD",
              truncated: false,
              files: [{ path: "src/Layout.tsx", status: "modified", added: 4, removed: 2 }],
            },
      ),
    );
  });
  const open = vi.fn();
  function Panel({ changes }: { changes: boolean }) {
    const controls = useTreeHandles();
    return (
      <aside aria-label={changes ? "Changes" : "Files"}>
        <button onClick={controls.toggle}>Toggle</button>
        <button onClick={controls.refresh}>Refresh</button>
        <Resources
          {...{ app, open, changes }}
          mode="tree"
          manual={controls.manual}
          handles={controls.handles}
          showDevices={vi.fn()}
          startDrag={vi.fn()}
        />
      </aside>
    );
  }
  render(
    <TreeProvider>
      <Panel changes={false} />
      <Panel changes />
    </TreeProvider>,
  );
  const files = within(screen.getByRole("complementary", { name: "Files" }));
  const git = within(screen.getByRole("complementary", { name: "Changes" }));
  const folder = await files.findByRole("button", { name: "src" });
  const diff = await git.findByRole("button", { name: /Layout.tsx/ });
  expect(git.getAllByText("dev")).toHaveLength(1);
  fireEvent.click(files.getByText("Toggle"));
  const file = await files.findByRole("button", { name: "Layout.tsx" });
  expect(folder.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(diff);
  fireEvent.click(file);
  expect(open).toHaveBeenNthCalledWith(1, {
    kind: "diff",
    owner: "lead",
    dir: "/repo",
    changes: { top: "/repo", against: "HEAD" },
    file: { path: "src/Layout.tsx", status: "modified", added: 4, removed: 2 },
  });
  expect(open).toHaveBeenNthCalledWith(2, {
    kind: "file",
    owner: "lead",
    ref: { path: "/repo/src/Layout.tsx" },
  });
  requests.length = 0;
  await act(async () => {
    fireEvent.click(git.getByText("Refresh"));
    await Promise.resolve();
  });
  expect(requests).toEqual(["/api/diff"]);
  expect(git.getByRole("button", { name: /Layout.tsx/ })).toBe(diff);
  requests.length = 0;
  await act(async () => {
    fireEvent.click(files.getByText("Refresh"));
    await Promise.resolve();
  });
  expect(requests.sort()).toEqual(["/repo", "/repo/src"]);
  expect(files.getByRole("button", { name: "Layout.tsx" })).toBe(file);
  fireEvent.click(git.getByText("Toggle"));
  expect(git.queryByText("Layout.tsx")).toBeNull();
  expect(files.getByText("Layout.tsx")).toBeTruthy();
  fireEvent.click(git.getByText("Toggle"));
  fireEvent.click(files.getByRole("button", { name: "Station" }));
  expect(files.queryByRole("button", { name: "Layout.tsx" })).toBeNull();
  expect(git.getByRole("button", { name: /Layout.tsx/ })).toBeTruthy();
  fireEvent.click(files.getByRole("button", { name: "Station" }));
  expect(files.getByRole("button", { name: "Layout.tsx" })).toBe(file);
});
