import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent, screen, within } from "@testing-library/react";
import { App } from "../src/App";
import type { Project, Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";

const NOW = Date.now();

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({
  id,
  name: id,
  project: "repo",
  hostId: "local",
  cwd: `/repo/${id}`,
  git: null,
  pr: null,
  agents: [],
  messages: [],
  createdAt: NOW - 5000,
  lastMessageAt: NOW - 5000,
  ...over,
});

const task = (id: string, over: Partial<Workspace> = {}): Workspace =>
  ws(id, { project: "", cwd: "", task: true, ...over });

const models = [
  { id: "claude-opus", label: "Opus", backend: "claude" as const, effortLevels: ["low", "high"] },
  {
    id: "gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    backend: "codex" as const,
    effortLevels: ["high", "max"],
  },
  { id: "cursor/other", label: "Other", backend: "cursor" as const },
];
const hosts = [
  { id: "local", label: "Local", type: "local" as const, connected: true, taskChat: true },
  { id: "m1", label: "Mac", type: "remote" as const, connected: true, taskChat: true },
];
const taskProject = (over: Partial<Project> = {}): Project => ({
  id: "tp1",
  name: "TaskP",
  root: "",
  leadWorkspaceId: "tlead",
  createdAt: NOW - 10_000,
  objectives: [],
  taskProject: true,
  ...over,
});

function boot(workspaces: Workspace[], projects: Project[], active: string, allHosts = hosts) {
  localStorage.setItem("activeWsId", active);
  render(<App />);
  const sock = FakeSocket.instances.at(-1)!;
  const recv = (f: unknown) => act(() => sock.receive(f));
  act(() => sock.open());
  recv({
    type: "init",
    workspaces,
    config: { presets: [], models, commands: [], hosts: {} },
    hosts: allHosts,
    projects,
  });
  return { sock, recv };
}

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("temporary conversations", () => {
  it("cancels an upgrade without sending and upgrades without renaming", () => {
    const t = task("t1");
    const { sock } = boot([t], [], "t1");
    fireEvent.click(screen.getByRole("button", { name: "Move to project" }));
    const dialog = () =>
      within(document.querySelector('[aria-label="Upgrade to project"]') as HTMLElement);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(document.querySelector('[aria-label="Upgrade to project"]')).toBeNull();
    expect(sock.frames().some((f) => f.type === "promote_task")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Move to project" }));
    fireEvent.click(dialog().getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({ type: "promote_task", workspaceId: "t1", name: "t1" });
  });

  it("includes an optional workspace folder when provided during upgrade", () => {
    const t = task("chord");
    const { sock } = boot([t], [], "chord");
    fireEvent.click(screen.getByRole("button", { name: "Move to project" }));
    const dialog = within(
      document.querySelector('[aria-label="Upgrade to project"]') as HTMLElement,
    );
    fireEvent.change(dialog.getByLabelText("Workspace folder (optional)"), {
      target: { value: "  D:\\projects\\chord  " },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "chord",
      name: "chord",
      path: "D:\\projects\\chord",
    });
  });

  it("keeps the conversation name when the project name is cleared", () => {
    const { sock } = boot([task("Study")], [], "Study");
    fireEvent.click(screen.getByRole("button", { name: "Move to project" }));
    const dialog = within(
      document.querySelector('[aria-label="Upgrade to project"]') as HTMLElement,
    );
    fireEvent.change(dialog.getByLabelText("Project name"), { target: { value: "   " } });
    fireEvent.click(dialog.getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "Study",
      name: "Study",
    });
  });

  it("submits the chosen effort and restores it for a new conversation on the same device", () => {
    const { sock } = boot([], [], "");
    const open = () => {
      fireEvent.click(
        within(screen.getByRole("region", { name: "Start a workspace" })).getByRole("button", {
          name: "New chat",
        }),
      );
      const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
      fireEvent.change(dlg.getByLabelText("Device"), { target: { value: "m1" } });
      return dlg;
    };
    const first = open();
    fireEvent.change(first.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.change(first.getByLabelText("Reasoning effort"), { target: { value: "high" } });
    fireEvent.click(first.getByText("Start"));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Temporary conversation",
      hostId: "m1",
      model: "claude-opus",
      effort: "high",
    });
    const second = open();
    expect(second.getByLabelText<HTMLSelectElement>("Model").value).toBe("claude-opus");
    expect(second.getByLabelText<HTMLSelectElement>("Reasoning effort").value).toBe("high");
  });

  it("sends the selected Codex model and effort for a temporary conversation", () => {
    const { sock } = boot([], [], "");
    fireEvent.click(
      within(screen.getByRole("region", { name: "Start a workspace" })).getByRole("button", {
        name: "New chat",
      }),
    );
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    fireEvent.change(dlg.getByLabelText("Device"), { target: { value: "local" } });
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "gpt-6.2-sol" } });
    fireEvent.change(dlg.getByLabelText("Reasoning effort"), { target: { value: "max" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      hostId: "local",
      name: "Temporary conversation",
      model: "gpt-6.2-sol",
      effort: "max",
    });
  });

  it("offers all device models when adding an agent to a task", async () => {
    const original = location.href;
    history.replaceState(null, "", "#/workspace/t1/add-agent");
    try {
      boot([task("t1")], [], "t1");
      fireEvent.click(document.querySelector(".dialog .model-picker-trigger") as HTMLElement);
      await act(async () => {});
      expect(document.querySelector('.model-picker-group[data-backend="claude"]')).not.toBeNull();
      expect(document.querySelector('.model-picker-group[data-backend="codex"]')).not.toBeNull();
      expect(document.querySelector('.model-picker-group[data-backend="cursor"]')).not.toBeNull();
    } finally {
      history.replaceState(null, "", original);
    }
  });
});

describe("task projects", () => {
  it("restores the project and its device when a worker form is opened from a link", () => {
    const original = location.href;
    history.replaceState(null, "", "#/project/tp1/new-worker");
    try {
      const lead = task("tlead", {
        hostId: "m1",
        projectLink: { projectId: "tp1", role: "lead" },
      });
      const { sock } = boot([lead], [taskProject({ hostId: "m1" })], lead.id);
      const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
      expect(dlg.getByText("New worker")).toBeTruthy();
      expect(dlg.getByLabelText<HTMLSelectElement>("Device").value).toBe("m1");
      fireEvent.change(dlg.getByLabelText("Device"), { target: { value: "local" } });
      fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
      fireEvent.click(dlg.getByRole("button", { name: "Start" }));
      expect(sock.frames()).toContainEqual({
        type: "create_task",
        name: "Worker",
        hostId: "local",
        model: "claude-opus",
        projectId: "tp1",
      });
    } finally {
      history.replaceState(null, "", original);
    }
  });

  it("binds a folder to an existing folderless task project from the header and Files panel", () => {
    const lead = task("chord", {
      hostId: "local",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock } = boot(
      [lead],
      [taskProject({ id: "tp1", name: "chord", hostId: "local" })],
      lead.id,
    );

    // 1. Explorer Files panel shows Bind folder CTA for a folderless task project
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    const explorer = within(screen.getByRole("complementary", { name: "Explorer" }));
    expect(explorer.getByText("No workspace folder")).toBeTruthy();
    fireEvent.click(explorer.getByRole("button", { name: "Bind folder" }));

    const dialog = within(screen.getByRole("dialog", { name: "Bind folder · chord" }));
    fireEvent.change(dialog.getByLabelText("Folder path"), {
      target: { value: "D:\\projects\\chord" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Bind folder" }));
    expect(sock.frames()).toContainEqual({
      type: "bind_project_folder",
      projectId: "tp1",
      path: "D:\\projects\\chord",
    });
  });
});
