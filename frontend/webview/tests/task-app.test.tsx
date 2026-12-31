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
  function pdfSearch() {
    const share = { id: "books", label: "Books", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    const source = { ...hosts[1], shares: [share], peerPool: 1 };
    const destination = { ...hosts[1], id: "m2", pdfImages: true, peerPool: 1 };
    const devices = [hosts[0], source, destination];
    const agent = {
      id: "a",
      name: "Reader",
      avatar: "glyph:diamond",
      color: "#999",
      model: "gpt-6.2-sol",
      isDefault: true,
    };
    const conversation = task("t1", { agents: [agent] });
    const { sock, recv } = boot([conversation], [], "t1", devices);
    fireEvent.click(screen.getByLabelText("Allow file search"));
    const consent = within(screen.getByRole("dialog", { name: "Allow task search" }));
    fireEvent.change(consent.getByLabelText("Mac (m1)"), { target: { value: "books" } });
    fireEvent.click(consent.getByRole("button", { name: "Allow once" }));
    const requestId = sock.frames().find((f) => f.type === "grant_task_search")!.requestId;
    const file = { path: "books/course.pdf", revision: "a".repeat(64), size: 300, modified: 1 };
    recv({
      type: "task_search_status",
      requestId,
      workspaceId: "t1",
      agentId: "a",
      state: "done",
      runs: [{ device: "m1", status: "done", result: { files: [file], partial: false } }],
    });
    const results = within(screen.getByRole("group", { name: "Selected folders" }));
    fireEvent.click(results.getByText(/Books · 1 match/));
    const open = () => {
      fireEvent.click(results.getByRole("button", { name: "Extract images" }));
      const dialog = within(screen.getByRole("dialog", { name: "Extract images" }));
      fireEvent.click(dialog.getByRole("radio"));
      for (const grant of dialog.getAllByRole("checkbox")) fireEvent.click(grant);
      return dialog.getByRole("button", { name: "Extract images" });
    };
    return { recv, sock, requestId, devices, conversation, open, file };
  }

  it("drops an open PDF confirmation if the selected shared folder disappears", () => {
    const { recv, sock, devices, open } = pdfSearch();
    open();
    recv({
      type: "hosts_update",
      hosts: devices.map((h) => (h.id === "m1" ? { ...h, shares: [] } : h)),
    });
    expect(screen.queryByRole("dialog", { name: "Extract images" })).toBeNull();
    recv({ type: "hosts_update", hosts: devices });
    expect(screen.queryByRole("dialog", { name: "Extract images" })).toBeNull();
    expect(sock.frames().some((f) => f.type === "extract_images")).toBe(false);
  });

  it("keeps the PDF source and receiving device visible and ignores late progress", () => {
    const { recv, sock, requestId, open, file } = pdfSearch();
    fireEvent.click(open());
    expect(sock.frames().filter((f) => f.type === "extract_images")).toEqual([
      {
        type: "extract_images",
        workspaceId: "t1",
        agentId: "a",
        requestId,
        device: "m1",
        destination: "m2",
        revision: file.revision,
        allowRead: true,
        allowExtract: true,
      },
    ]);
    const progress = { type: "task_pdf_status", requestId, destination: "m2" };
    recv({ ...progress, state: "extracting" });
    recv({ ...progress, state: "done", result: { images: ["iVBORw0KGgo="], partial: false } });
    recv({ ...progress, state: "sending" });
    const result = screen.getByText(/Images ready/).closest('[role="status"]')!;
    expect(result.textContent).toContain("Mac (m1)");
    expect(result.textContent).toContain(file.path);
    expect(result.textContent).toContain("Mac (m2)");
    expect(screen.getByText("Save image 1").getAttribute("download")).toBe("image-1.png");
  });

  it("closes a conversation search after promotion, even when the workspace ID stays the same", () => {
    const { recv, sock, conversation } = pdfSearch();
    recv({ type: "project_updated", project: taskProject({ leadWorkspaceId: "t1" }) });
    recv({
      type: "workspace_updated",
      workspace: { ...conversation, projectLink: { projectId: "tp1", role: "lead" } },
    });
    expect(sock.frames().filter((f) => f.type === "cancel_task_search")).toHaveLength(1);
    expect(screen.queryByLabelText("File search")).toBeNull();
  });

  it("keeps unselected devices and completed results when retrying a partial search", () => {
    const share = { id: "books", label: "Books", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    const devices = [...hosts, { ...hosts[1], id: "m2", label: "Laptop" }].map((host) => ({
      ...host,
      shares: [share],
    }));
    const agent = {
      id: "a",
      name: "Architect",
      avatar: "glyph:diamond",
      color: "#999",
      model: "gpt-6.2-sol",
      isDefault: true,
    };
    const { sock, recv } = boot([task("t1", { agents: [agent] })], [], "t1", devices);
    const click = (name: string) => fireEvent.click(screen.getByText(name, { selector: "button" }));
    const grant = () =>
      sock
        .frames()
        .filter((f) => f.type === "grant_task_search")
        .at(-1)!;
    const status = (requestId: unknown, state: string, runs: unknown[]) =>
      recv({ type: "task_search_status", workspaceId: "t1", agentId: "a", requestId, state, runs });
    const finished = (device: string) => ({
      device,
      status: "done",
      result: { files: [], partial: false },
    });
    fireEvent.click(screen.getByLabelText("Allow file search"));
    for (const host of devices)
      fireEvent.change(screen.getByLabelText(host.label), { target: { value: "books" } });
    click("Allow once");
    const first = grant().requestId;
    status(first, "done", [
      finished("local"),
      { device: "m1", status: "failed" },
      { device: "m2", status: "offline" },
    ]);
    click("Retry missing devices");
    fireEvent.change(screen.getByLabelText("Laptop"), { target: { value: "" } });
    click("Allow once");
    const second = grant();
    expect(second.targets).toEqual([{ device: "m1", share: "books", version: share.version }]);
    expect(second.requestId).not.toBe(first);
    status(
      first,
      "done",
      devices.map(({ id }) => finished(id)),
    );
    status(second.requestId, "searching", [finished("m2"), { device: "m1", status: "running" }]);
    status(second.requestId, "done", [finished("m1")]);
    const results = () => within(screen.getByLabelText("File search"));
    expect(results().getByText(/Partial results/)).toBeTruthy();
    expect(results().getByText(/Laptop · Books · offline/)).toBeTruthy();
    expect(results().getByText(/Local · Books · 0 matches/)).toBeTruthy();
    const tabs = screen.getAllByLabelText("Search results", { selector: '[role="tab"]' });
    expect(tabs).toHaveLength(1);
    status(first, "failed", []);
    expect(screen.queryByText("Search permission unavailable")).toBeNull();
    click("Retry missing devices");
    click("Allow once");
    expect(grant().targets).toEqual([{ device: "m2", share: "books", version: share.version }]);
    const third = grant().requestId;
    status(third, "done", []);
    expect(results().getByText(/Partial results/)).toBeTruthy();
    expect(results().getByText(/Laptop · Books · failed/)).toBeTruthy();
    click("Retry missing devices");
    click("Allow once");
    status(grant().requestId, "done", [finished("m2")]);
    expect(results().getByText(/Search complete/)).toBeTruthy();
    expect(results().getAllByText(/Books · 0 matches/)).toHaveLength(3);
    expect(results().queryByText("Retry missing devices")).toBeNull();
  });

  function openUpgrade() {
    fireEvent.click(screen.getByLabelText("Move to project", { selector: "button" }));
    return within(screen.getByRole("dialog", { name: "Upgrade to project" }));
  }

  it("cancels an upgrade without sending and upgrades without renaming", () => {
    const t = task("t1");
    const { sock } = boot([t], [], "t1");
    fireEvent.click(openUpgrade().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Upgrade to project" })).toBeNull();
    expect(sock.frames().some((f) => f.type === "promote_task")).toBe(false);

    fireEvent.click(openUpgrade().getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({ type: "promote_task", workspaceId: "t1", name: "t1" });
  });

  it("includes an optional workspace folder when provided during upgrade", () => {
    const t = task("chord");
    const { sock, recv } = boot([t], [], "chord");
    const dialog = openUpgrade();
    expect(dialog.queryByText(/fresh sessions/i)).toBeNull();
    const folder = dialog.getByLabelText("Folder (optional)");
    fireEvent.change(folder, {
      target: { value: "  D:\\projects\\chord  " },
    });
    expect(dialog.getByText(/fresh sessions.*folder access/i)).toBeTruthy();
    const upgrade = dialog.getByRole<HTMLButtonElement>("button", { name: "Upgrade" });
    recv({ type: "hosts_update", hosts: [hosts[1]] });
    expect(upgrade.disabled).toBe(true);
    fireEvent.submit(folder.closest("form")!);
    expect(sock.frames().some((f) => f.type === "promote_task")).toBe(false);
    recv({ type: "hosts_update", hosts });
    expect(upgrade.disabled).toBe(false);
    fireEvent.click(upgrade);
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "chord",
      name: "chord",
      path: "D:\\projects\\chord",
    });
  });

  it("keeps the conversation name when the project name is cleared", () => {
    const { sock } = boot([task("Study")], [], "Study");
    const dialog = openUpgrade();
    fireEvent.change(dialog.getByLabelText("Project name"), { target: { value: "   " } });
    fireEvent.click(dialog.getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "Study",
      name: "Study",
    });
  });

  it("requires a new folder review when another agent joins the conversation", () => {
    const lead = task("Study");
    const { sock, recv } = boot([lead], [], lead.id);
    const dialog = openUpgrade();
    fireEvent.change(dialog.getByLabelText("Folder (optional)"), {
      target: { value: "/study" },
    });
    recv({
      type: "workspace_updated",
      workspace: {
        ...lead,
        agents: [
          {
            id: "a",
            name: "Alice",
            model: "gpt-6.2-sol",
            avatar: "",
            color: "#999",
            isDefault: true,
          },
        ],
      },
    });
    const submit = dialog.getByRole<HTMLButtonElement>("button", { name: "Upgrade" });
    expect(submit.disabled).toBe(true);
    expect(dialog.getByText(/Alice/)).toBeTruthy();
    fireEvent.submit(submit.closest("form")!);
    expect(sock.frames().some((f) => f.type === "promote_task")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "Confirm updated access" }));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "Study",
      name: "Study",
      path: "/study",
    });
  });

  it("submits the chosen effort and restores it for a new conversation on the same device", () => {
    const { sock } = boot([], [], "");
    const open = () => {
      fireEvent.click(
        within(screen.getByRole("region", { name: "Get started" })).getByRole("button", {
          name: "New chat",
        }),
      );
      const dlg = within(screen.getByRole("dialog", { name: "New chat" }));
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

  it("requires a folder when the device cannot start a temporary chat", () => {
    const { sock } = boot([], [], "", [{ ...hosts[0], taskChat: false }]);
    fireEvent.click(
      within(screen.getByRole("region", { name: "Get started" })).getByRole("button", {
        name: "New chat",
      }),
    );
    const form = within(screen.getByRole("dialog", { name: "New chat" }));
    const input = form.getByLabelText<HTMLInputElement>("Folder");
    expect(input.required).toBe(true);
    expect(form.queryByLabelText("Model")).toBeNull();
    fireEvent.change(input, { target: { value: "/home/repo" } });
    fireEvent.click(form.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual(
      expect.objectContaining({ type: "create_workspace", hostId: "local", path: "/home/repo" }),
    );
  });

  it("opens a single chat form and routes a folder on the chosen device without starting a temporary chat", () => {
    const { sock } = boot([], [], "");
    fireEvent.click(
      within(screen.getByRole("region", { name: "Get started" })).getByRole("button", {
        name: "New chat",
      }),
    );
    const form = within(screen.getByRole("dialog", { name: "New chat" }));
    fireEvent.change(form.getByLabelText("Device"), { target: { value: "local" } });
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "Docs" } });
    fireEvent.change(form.getByLabelText("Folder (optional)"), { target: { value: "/repo/docs" } });
    expect(form.queryByLabelText("Model")).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_workspace",
      hostId: "local",
      name: "Docs",
      path: "/repo/docs",
    });
    expect(sock.frames()).not.toContainEqual(expect.objectContaining({ type: "create_task" }));
  });
  it("sends the selected Codex model and effort for a temporary conversation", () => {
    const { sock } = boot([], [], "");
    fireEvent.click(
      within(screen.getByRole("region", { name: "Get started" })).getByRole("button", {
        name: "New chat",
      }),
    );
    const dlg = within(screen.getByRole("dialog", { name: "New chat" }));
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
  const editor = {
    id: "a",
    name: "Builder",
    avatar: "B",
    color: "#999",
    model: "gpt-6.2-sol",
    isDefault: true,
    busy: true,
  };

  it("updates the live folder warning on activity, directory changes and archive", () => {
    const cwd = "D:/Projects/Study";
    const other = ws("other", { name: "Docs", cwd: "d:\\projects\\study\\", agents: [editor] });
    const { recv } = boot(
      [
        ws("current", { cwd, agents: [editor] }),
        ws("remote", { hostId: "m1", cwd, agents: [editor] }),
        ws("worktree", { cwd: cwd + "-copy", agents: [editor] }),
        other,
      ],
      [],
      "current",
    );
    const warning = () =>
      screen.getByRole("region", { name: "Chat" }).querySelector(".folder-activity bdi")
        ?.textContent;
    expect(warning()).toBe("Docs");
    const state = (state: string) =>
      recv({ type: "agent_state", workspaceId: "other", agentId: "a", state });
    state("idle");
    expect(warning()).toBeUndefined();
    state("waiting");
    expect(warning()).toBe("Docs");
    recv({ type: "workspace_updated", workspace: { ...other, cwd: cwd + "/nested" } });
    expect(warning()).toBeUndefined();
    recv({ type: "workspace_updated", workspace: other });
    expect(warning()).toBe("Docs");
    recv({ type: "workspace_archived", workspaceId: "other", archivedAt: NOW });
    expect(warning()).toBeUndefined();
    recv({
      type: "workspace_updated",
      workspace: ws("current", {
        cwd,
        agents: [editor, { ...editor, id: "b", name: "Reviewer", isDefault: false }],
      }),
    });
    expect(warning()).toBe("Builder, Reviewer");
  });

  it("shows active folders before upgrading, respecting case on a POSIX device", () => {
    boot([task("reader"), ws("Docs", { cwd: "/home/kit", agents: [editor] })], [], "reader");
    fireEvent.click(screen.getByLabelText("Move to project"));
    const folder = screen.getByLabelText("Folder (optional)");
    const hint = () => document.querySelector(".dialog .folder-activity")?.textContent;
    fireEvent.change(folder, { target: { value: "/home/KIT" } });
    expect(hint()).toBeUndefined();
    fireEvent.change(folder, { target: { value: "/home/kit/" } });
    expect(hint()).toContain("Docs");
    fireEvent.change(folder, { target: { value: "" } });
    expect(hint()).toBeUndefined();
  });

  it("creates a project worker on a device chosen in the docked Devices tab", () => {
    const lead = task("tlead", {
      hostId: "local",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock } = boot([lead], [taskProject({ hostId: "local" })], lead.id);
    fireEvent.click(screen.getByRole("tab", { name: "Devices" }));
    const devices = within(screen.getByRole("tabpanel", { name: "Devices" }));
    fireEvent.click(devices.getByRole("button", { name: /Mac.*Online/ }));
    fireEvent.click(devices.getByRole("button", { name: "New worker on Mac" }));
    const dialog = within(screen.getByRole("dialog", { name: "New worker" }));
    expect(dialog.getByLabelText<HTMLSelectElement>("Device").value).toBe("m1");
    fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dialog.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual(
      expect.objectContaining({ type: "create_task", hostId: "m1", projectId: "tp1" }),
    );
  });

  it("restores the project and its device when a worker form is opened from a link", () => {
    const original = location.href;
    history.replaceState(null, "", "#/project/tp1/new-worker");
    try {
      const lead = task("tlead", {
        hostId: "m1",
        projectLink: { projectId: "tp1", role: "lead" },
      });
      const { sock } = boot([lead], [taskProject({ hostId: "m1" })], lead.id);
      const dlg = within(screen.getByRole("dialog", { name: "New worker" }));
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

  it("binds a folder to an existing folderless task project from the Files panel", () => {
    const lead = task("chord", {
      hostId: "local",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot(
      [lead, ws("Current work", { cwd: "D:/projects/chord", agents: [editor] })],
      [taskProject({ id: "tp1", name: "chord", hostId: "local" })],
      lead.id,
    );

    const files = within(screen.getByRole("tabpanel", { name: "Files" }));
    expect(files.getByText("No project folder bound.")).toBeTruthy();
    fireEvent.click(files.getByRole("button", { name: "Bind folder" }));

    const dialog = within(screen.getByRole("dialog", { name: "Bind folder · chord" }));
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Bind folder" }).disabled).toBe(
      true,
    );
    expect(dialog.getByText(/workers.*fresh sessions.*folder access/i)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText("Folder path"), {
      target: { value: "D:\\projects\\chord" },
    });
    expect(dialog.getByText("Current work")).toBeTruthy();
    const bind = dialog.getByRole<HTMLButtonElement>("button", { name: "Bind folder" });
    recv({ type: "hosts_update", hosts: [hosts[1]] });
    expect(bind.disabled).toBe(true);
    fireEvent.submit(bind.closest("form")!);
    expect(sock.frames().some((f) => f.type === "bind_project_folder")).toBe(false);
    recv({ type: "hosts_update", hosts });
    expect(bind.disabled).toBe(false);
    fireEvent.click(bind);
    expect(sock.frames()).toContainEqual({
      type: "bind_project_folder",
      projectId: "tp1",
      path: "D:\\projects\\chord",
    });
  });

  it("keeps remote members without giving them access to a different device's folder", () => {
    const lead = task("Leader", { projectLink: { projectId: "tp1", role: "lead" } });
    const worker = task("Design", { projectLink: { projectId: "tp1", role: "worker" } });
    const remote = task("Research", {
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "worker" },
    });
    const project = taskProject({ leadWorkspaceId: lead.id });
    const { sock, recv } = boot([lead, worker, remote], [project], lead.id);
    const files = within(screen.getByRole("tabpanel", { name: "Files" }));
    fireEvent.click(files.getByRole("button", { name: "Bind folder" }));
    const dialog = within(screen.getByRole("dialog", { name: "Bind folder · TaskP" }));
    fireEvent.change(dialog.getByLabelText("Folder path"), { target: { value: "/study" } });
    const submit = dialog.getByRole<HTMLButtonElement>("button", { name: "Bind folder" });
    expect(submit.disabled).toBe(false);
    expect(dialog.getByText(/Design/)).toBeTruthy();
    expect(
      dialog.getByText(/Research.*Mac.*stay in this project without folder access/),
    ).toBeTruthy();
    expect(sock.frames().some((f) => f.type === "bind_project_folder")).toBe(false);
    recv({ type: "workspace_archived", workspaceId: remote.id, archivedAt: NOW });
    expect(
      dialog.getByText(/Research.*Mac.*stay in this project without folder access/),
    ).toBeTruthy();
    expect(submit.disabled).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Confirm updated access" }));
    fireEvent.click(submit);
    expect(sock.frames()).toContainEqual({
      type: "bind_project_folder",
      projectId: project.id,
      path: "/study",
    });
  });
});
