import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NavigationContext, useNavigation } from "../src/core/navigation";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import {
  useServer,
  type IssueModule,
  type Objective,
  type Project,
  type Workspace,
} from "../src/state/useServer";
import { BoardStage } from "../src/project/BoardStage";
import styles from "../src/project/board.css?raw";
import { ConfirmDialog } from "../src/workspace/dialogs";
import { mockOutbox } from "./ack-store";
import { FakeSocket } from "./fakeSocket";

const objective = (id: string, title: string, changes: Partial<Objective> = {}): Objective => ({
  id,
  title,
  area: id.split("/")[0],
  goal: `Deliver ${title}`,
  status: "active",
  priority: "normal",
  tasks: [],
  dependsOn: [],
  decisions: [],
  sessions: [],
  updatedAt: Date.now(),
  ...changes,
});
const core = objective("core/layout", "Make the layout");
const shell = objective("ui/shell", "Wire the shell", {
  dependsOn: [core.id],
  sessions: ["worker"],
  context: "Decision log in notes/layout.md.",
  tasks: [{ id: "t1", text: "Make the controls fit", state: "doing", session: "worker" }],
});
const project: Project = {
  id: "p1",
  name: "Arteam",
  root: "/repo",
  leadWorkspaceId: "lead",
  createdAt: 0,
  objectives: [core, shell],
};
const modules: IssueModule[] = [
  {
    id: "inspector",
    title: "Inspector",
    groups: [],
    objectives: [],
    updatedAt: Date.now(),
    issues: [
      {
        id: "12-09#1",
        text: "Pane loses the file target",
        state: "open",
        evidence: "V",
        tags: ["route"],
        objectives: [shell.id],
      },
      {
        id: "12-09#2",
        text: "Picker starts under the toolbar",
        state: "accepted",
        evidence: "H",
        tags: [],
        objectives: [],
      },
    ],
  },
];
const workspace = (id: string, role: "lead" | "worker"): Workspace => ({
  id,
  name: `${id} session`,
  project: "Arteam",
  cwd: "/repo",
  hostId: "local",
  messages: [],
  agents: [],
  createdAt: 0,
  projectLink: { projectId: project.id, role },
});

function Harness({ rename = () => {} }: { rename?: (project: Project) => void }) {
  const server = useServer();
  const { nav } = useNavigation("worker");
  const { controllers, drafts } = useWorkspaceControllers(server, nav, true);
  const [modal, setModal] = useState(false);
  return (
    <NavigationContext.Provider value={nav}>
      <div className="yoke-root">
        <textarea
          aria-label="Draft"
          value={controllers.composer.text}
          ref={controllers.composer.attachTextarea}
          onChange={(e) =>
            controllers.composer.changeText(e.currentTarget.value, e.currentTarget.selectionStart)
          }
        />
        <button onClick={() => setModal(true)}>Show confirmation</button>
        <output aria-label="Current session">{controllers.session.activeWs?.name}</output>
        <BoardStage
          server={server}
          nav={nav}
          drafts={drafts}
          controllers={controllers}
          openSettings={() => nav.patch({ settings: "General" })}
          onRenameProject={rename}
        />
        {modal && (
          <ConfirmDialog
            title="Confirm an action"
            body="Confirm"
            confirmLabel="Confirm"
            onConfirm={() => setModal(false)}
            onClose={() => setModal(false)}
          />
        )}
      </div>
    </NavigationContext.Provider>
  );
}

function boot(rename?: (project: Project) => void) {
  history.replaceState(null, "", "#/project/p1/board");
  const view = render(<Harness rename={rename} />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [workspace("lead", "lead"), workspace("worker", "worker")],
      projects: [project],
      hosts: [],
      config: { presets: [], models: [], commands: [] },
    });
    socket.receive({ type: "project_issues", projectId: project.id, modules });
  });
  return { ...view, socket };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  mockOutbox();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("lays out dependencies, follows linked objectives and adds the objective to the lead draft", async () => {
  const { container } = boot();
  const board = screen.getByRole("region", { name: "Arteam board" });
  expect(within(board).queryByRole("dialog")).toBeNull();
  fireEvent.click(within(board).getByRole("button", { name: "Graph" }));
  const graph = within(board).getByRole("group", { name: "Objective dependencies" });
  fireEvent.click(within(graph).getByRole("button", { name: /Wire the shell/ }));
  expect(
    container
      .querySelector(`path[data-dependency="${core.id}>${shell.id}"]`)
      ?.getAttribute("data-highlighted"),
  ).toBe("true");
  const detail = within(board).getByRole("complementary", { name: shell.title });
  const task = within(detail).getByText("Make the controls fit").closest("li")!;
  expect(task.firstElementChild?.textContent).toBe("◐");
  expect(task.children[1].textContent).toBe("Make the controls fit");
  fireEvent.click(within(detail).getByRole("button", { name: core.title }));
  expect(within(board).getByRole("complementary", { name: core.title })).toBeTruthy();
  fireEvent.click(within(graph).getByRole("button", { name: /Wire the shell/ }));
  fireEvent.click(within(board).getByRole("button", { name: "Ask Lead" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Current session").textContent).toBe("lead session"),
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Draft" }).value).toBe(
    `About ${shell.id}: `,
  );
  expect(screen.queryByRole("region", { name: "Arteam board" })).toBeNull();
});

it("filters Issues by module, evidence and state and jumps to linked objectives and sessions", async () => {
  boot();
  const board = screen.getByRole("region", { name: "Arteam board" });
  fireEvent.click(within(board).getByRole("button", { name: /^Issues/ }));
  fireEvent.click(within(board).getByRole("button", { name: /Inspector\s*1/ }));
  expect(within(board).queryByRole("button", { name: /Picker starts/ })).toBeNull();
  fireEvent.click(within(board).getByRole("button", { name: "Accepted 1" }));
  expect(within(board).getByRole("button", { name: /Picker starts/ })).toBeTruthy();
  const evidence = within(board).getByRole("group", { name: "Evidence" });
  fireEvent.click(within(evidence).getByRole("button", { name: "V 1" }));
  expect(within(board).queryByRole("button", { name: /Picker starts/ })).toBeNull();
  fireEvent.click(within(board).getByRole("button", { name: /Pane loses/ }));
  const issue = within(board).getByRole("complementary", { name: "Issue 12-09#1" });
  expect(within(issue).getByText(/Confirmed by a probe/)).toBeTruthy();
  fireEvent.click(within(issue).getByRole("button", { name: shell.title }));
  const detail = within(board).getByRole("complementary", { name: shell.title });
  fireEvent.click(within(detail).getAllByRole("button", { name: "worker session" })[0]);
  await waitFor(() =>
    expect(screen.getByLabelText("Current session").textContent).toBe("worker session"),
  );
  expect(screen.queryByRole("region", { name: "Arteam board" })).toBeNull();
});

it("reads linked Notes, opens the file via the editor API and unwinds only the active layer", async () => {
  const fetcher = vi.fn((url: string, _options?: RequestInit) => {
    const path = new URL(url, document.baseURI).searchParams.get("path");
    return Promise.resolve(
      url === "api/open"
        ? Response.json({ opened: "/repo/notes/layout.md" })
        : Response.json(
            path === "notes"
              ? {
                  kind: "dir",
                  path: "/repo/notes",
                  entries: [{ name: "layout.md", dir: false, size: 18 }],
                  truncated: false,
                }
              : {
                  kind: "text",
                  path: "/repo/notes/layout.md",
                  ref: "notes/layout.md",
                  content: "# Layout rules\n\nUse the grid.",
                  size: 18,
                  truncated: false,
                },
          ),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const rename = vi.fn();
  boot(rename);
  const board = screen.getByRole("region", { name: "Arteam board" });
  fireEvent.click(within(board).getByRole("button", { name: "Rename Arteam" }));
  expect(rename).toHaveBeenCalledWith(project);
  let detail = within(board).getByRole("complementary", { name: shell.title });
  fireEvent.click(within(detail).getByText("notes/layout.md"));
  expect(await within(board).findByRole("heading", { name: "Layout rules" })).toBeTruthy();
  expect(
    within(board).getByRole("treeitem", { name: "layout.md" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(within(board).getByRole("button", { name: "VS Code" }));
  expect(fetcher).toHaveBeenCalledWith("api/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project: project.id, path: "notes/layout.md" }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Show confirmation" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByText("Confirm an action")).toBeNull();
  expect(within(board).getByRole("heading", { name: "Layout rules" })).toBeTruthy();
  fireEvent.keyDown(board, { key: "Escape" });
  detail = within(board).getByRole("complementary", { name: shell.title });
  expect(within(detail).getByText("Make the controls fit")).toBeTruthy();
  const search = within(board).getByRole("searchbox", { name: "Search objectives" });
  fireEvent.change(search, { target: { value: "term" } });
  fireEvent.keyDown(search, { key: "Escape" });
  expect((search as HTMLInputElement).value).toBe("");
  fireEvent.keyDown(board, { key: "Escape" });
  expect(within(board).queryByRole("complementary", { name: shell.title })).toBeNull();
  fireEvent.keyDown(board, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Arteam board" })).toBeNull();
});

it("keeps Board embedded in the stage and aligns the task mark and its text in the same row", () => {
  expect(styles).toMatch(
    /\.yoke-root \.yoke-board \.bp-tasks > li\s*\{[^}]*grid-template-columns: 12px minmax\(0, 1fr\)/,
  );
  expect(styles).toContain("@container yoke-board");
  expect(styles).not.toMatch(/gradient\(/);
});
