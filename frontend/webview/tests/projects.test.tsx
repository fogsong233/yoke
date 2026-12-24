import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chipLabelFor } from "../src/chat/messages";
import { useServer, type Workspace, type Project, type Message } from "../src/state/useServer";
import { CreateWorkspaceDialog } from "../src/workspace/dialogs";
import { FakeSocket } from "./fakeSocket";

const NOW = 1_800_000_000_000;

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({
  id,
  name: id,
  project: "repo",
  hostId: "local",
  cwd: "/repo",
  git: null,
  pr: null,
  agents: [],
  messages: [],
  createdAt: NOW - 5000,
  lastMessageAt: NOW - 5000,
  ...over,
});

const project: Project = {
  id: "p1",
  name: "clice",
  root: "/repo/clice",
  leadWorkspaceId: "lead",
  createdAt: NOW - 10_000,
  objectives: [],
};

const lead = ws("lead", {
  name: "clice · lead",
  cwd: "/repo/clice",
  projectLink: { projectId: "p1", role: "lead" },
  lastMessageAt: NOW - 4000,
});
const worker = ws("w1", {
  name: "modules",
  cwd: "/wt/clice-modules",
  projectLink: { projectId: "p1", role: "worker" },
  lastMessageAt: NOW - 1000,
});

describe("panel tools in the steps", () => {
  it("read as their own names; other MCP tools keep their server", () => {
    expect(chipLabelFor("mcp__panel__start_session")).toBe("start_session");
    expect(chipLabelFor("mcp__github__get_issue")).toBe("github · get_issue");
    expect(chipLabelFor("Bash")).toBe("Bash");
  });
});

describe("project frames", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("unlink sessions and drop a deleted project, keeping loaded history", () => {
    const { result } = renderHook(() => useServer());
    const ws = FakeSocket.instances.at(-1)!;
    const history: Message = {
      id: "m",
      kind: "user",
      agentId: null,
      content: "hi",
      timestamp: NOW,
      status: "done",
    };
    act(() => {
      ws.open();
      ws.receive({
        type: "init",
        workspaces: [lead, worker],
        config: { presets: [], models: [], commands: [], hosts: {} },
        hosts: [],
        projects: [project],
      });
      ws.receive({ type: "workspace_messages", workspaceId: "w1", messages: [history] });
    });
    expect(result.current.projects).toEqual([project]);

    act(() => {
      ws.receive({ type: "workspace_updated", workspace: { ...worker, projectLink: undefined } });
      ws.receive({ type: "project_deleted", projectId: "p1" });
    });
    const w1 = result.current.workspaces.find((w) => w.id === "w1")!;
    expect(w1.projectLink).toBeUndefined();
    expect(w1.messages).toEqual([history]);
    expect(result.current.projects).toEqual([]);
  });

  it("send project management requests", () => {
    const { result } = renderHook(() => useServer());
    const ws = FakeSocket.instances.at(-1)!;
    act(() => ws.open());
    result.current.renameProject("p1", "clice 2");
    result.current.deleteProject("p1");
    expect(ws.frames()).toEqual([
      { type: "rename_project", projectId: "p1", name: "clice 2" },
      { type: "delete_project", projectId: "p1" },
    ]);
  });
});

describe("CreateWorkspaceDialog", () => {
  it("makes a workspace: every folder is a project, so there is no project option", () => {
    const onCreate = vi.fn();
    const { getByPlaceholderText, getByText, queryByRole } = render(
      <CreateWorkspaceDialog
        hosts={[{ id: "local", type: "local", label: "Local", connected: true }]}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={() => {}}
        dirSuggestions={{ prefix: "", dirs: [] }}
      />,
    );
    fireEvent.change(getByPlaceholderText("~/workspace/..."), {
      target: { value: "/repo/clice" },
    });
    expect(queryByRole("checkbox")).toBeNull();
    fireEvent.click(getByText("Create"));
    expect(onCreate).toHaveBeenCalledWith("clice", "/repo/clice", "local", undefined);
  });

  it("closes on Escape, the path's suggestions first", () => {
    const onClose = vi.fn();
    const { getByPlaceholderText, container } = render(
      <CreateWorkspaceDialog
        hosts={[{ id: "local", type: "local", label: "Local", connected: true }]}
        onClose={onClose}
        onCreate={() => {}}
        onListDirs={() => {}}
        dirSuggestions={{ prefix: "/repo/", dirs: ["/repo/clice/", "/repo/other/"] }}
      />,
    );
    fireEvent.change(getByPlaceholderText("~/workspace/..."), { target: { value: "/repo/" } });
    expect(container.querySelector(".dir-suggest")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(container.querySelector(".dir-suggest")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
