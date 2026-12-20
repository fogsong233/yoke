import "./loadThemes";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent, within } from "@testing-library/react";
import { startAppearance, appearanceReady, updateAppearance } from "../src/appearance";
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

const frame = () =>
  act(() => {
    vi.advanceTimersByTime(20);
  });

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
  updateAppearance({ theme: "one-dark" });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function clipSelection(start: number, end: number) {
  const node = document.querySelector(".code-text code")!.firstChild!;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event("selectionchange"));
  fireEvent.click(within(document.body).getByRole("button", { name: /Add to draft/ }));
}

describe("temporary conversations", () => {
  it("collects only selected text from two devices in the active draft without sending or granting access", async () => {
    const share = { id: "docs", label: "Docs", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    const { sock, recv } = boot([task("here"), task("there", { hostId: "m1" })], [], "here");
    recv({ type: "hosts_update", hosts: hosts.map((h) => ({ ...h, shares: [share] })) });
    const fetcher = vi.fn((url: string) => {
      const params = new URL(url, "http://localhost/").searchParams;
      const id = params.get("device");
      const path = params.get("path");
      return Promise.resolve(
        Response.json(
          path === "."
            ? { kind: "dir", path, entries: [{ name: "same.txt", dir: false, size: 32 }] }
            : {
                kind: "text",
                path,
                content: "private\nsecret " + id + " rest\n",
                size: 32,
                truncated: false,
              },
        ),
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const text = document.querySelector("textarea")!;
    fireEvent.input(text, { target: { value: "Compare" } });
    for (const h of hosts) {
      fireEvent.click(document.querySelector(".conversation-device")!);
      const section = within(document.body).getByRole("region", { name: h.label });
      await act(async () => {
        fireEvent.click(within(section).getByText("Docs"));
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        fireEvent.click(within(document.body).getByText("same.txt"));
        await vi.advanceTimersByTimeAsync(0);
      });
      clipSelection(15, 15 + h.id.length);
      expect(text.value).toContain(h.label + " · Docs");
      expect(text.value).toContain("\n" + h.id + "\n");
      expect(text.value).not.toMatch(/private|secret|rest/);
      expect(document.querySelector(".dialog-device-files")).toBeNull();
    }
    expect(text.value.match(/same.txt:2/g)).toHaveLength(2);
    expect(text.value.startsWith("Compare")).toBe(true);
    expect(localStorage.getItem("agent-team.draft.here")).toBe(text.value);
    expect(localStorage.getItem("agent-team.draft.there")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(
      sock
        .frames()
        .some((f) => ["grant_task_search", "send_message", "create_task"].includes(String(f.type))),
    ).toBe(false);
  });

  it("clips the right revision when two devices return the same path in reverse order", async () => {
    const agent = {
      id: "a",
      name: "Alice",
      model: "claude-opus",
      avatar: "a",
      color: "blue",
      isDefault: true,
    };
    const { sock, recv } = boot([task("t", { agents: [agent] })], [], "t");
    const share = { id: "docs", label: "Docs", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    recv({
      type: "hosts_update",
      hosts: hosts.map((h) => ({
        ...h,
        shares: h.id === "m1" ? [share, { ...share, id: "work" }] : [share],
      })),
    });
    fireEvent.click(document.querySelector(".conversation-device")!);
    const page = within(document.body);
    expect(page.getByText("Docs (work)")).toBeTruthy();
    expect(page.getByText("Docs (docs)")).toBeTruthy();
    fireEvent.click(page.getByRole("button", { name: "Search across devices" }));
    expect(page.getByRole("option", { name: "Docs (docs)" })).toBeTruthy();
    for (const h of hosts)
      fireEvent.change(page.getByLabelText(h.label), { target: { value: share.id } });
    fireEvent.click(page.getByRole("button", { name: "Allow once" }));
    const path = "report.txt";
    const load = vi.fn((url: string) =>
      Promise.resolve(
        Response.json({ kind: "text", path, content: "public private", size: 14, ref: url }),
      ),
    );
    vi.stubGlobal("fetch", load);
    recv({
      type: "task_search_status",
      requestId: 1,
      workspaceId: "t",
      agentId: "a",
      state: "done",
      runs: ["m1", "local"].map((device, i) => ({
        device,
        status: "done",
        result: {
          partial: false,
          files: [{ path, size: 14, modified: 42, revision: String(i).repeat(64) }],
        },
      })),
    });
    expect(load).not.toHaveBeenCalled();
    const header = page.getByText(/Mac · Docs \(docs\) · 1 match/);
    fireEvent.click(header);
    await act(async () => {
      fireEvent.click(within(header.closest("details")!).getByText(path));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      Object.fromEntries(new URL(load.mock.calls[0][0], document.baseURI).searchParams),
    ).toEqual({
      device: "m1",
      share: share.id,
      version: share.version,
      path,
      revision: "0".repeat(64),
    });
    clipSelection(0, 6);
    const draft = document.querySelector("textarea")!.value;
    expect(draft).toContain("Mac · Docs (docs) · report.txt:1");
    expect(draft).toContain("public");
    expect(draft).not.toMatch(/private|Local/);
    expect(page.getByText(/Local · Docs · 1 match/)).toBeTruthy();
    expect(sock.frames().some((f) => f.type === "send_message")).toBe(false);
  });

  it("switches to an existing chat by device without disturbing either draft", () => {
    localStorage.setItem("agent-team.draft.there", "on Mac");
    const { sock } = boot([task("here"), task("there", { hostId: "m1" })], [], "here");
    fireEvent.input(document.querySelector("textarea")!, { target: { value: "keep here" } });
    fireEvent.click(document.querySelector(".conversation-device")!);
    const device = within(within(document.body).getByRole("region", { name: "Mac" }));
    fireEvent.click(device.getByText(/Other chats/));
    fireEvent.click(device.getByText("there"));
    expect(document.querySelector(".dialog-device-picker")).toBeNull();
    expect(document.querySelector(".panel-title")?.textContent).toBe("there");
    expect(document.querySelector("textarea")!.value).toBe("on Mac");
    expect(localStorage.getItem("agent-team.draft.here")).toBe("keep here");
    expect(sock.frames().some((f) => f.type === "send_message")).toBe(false);
  });

  it("separates chats from projects and identifies each chat's own device", () => {
    const lead = task("tlead", { projectLink: { projectId: "tp1", role: "lead" } });
    const { recv } = boot(
      [lead, task("desk"), task("away", { hostId: "m1" })],
      [taskProject()],
      "away",
    );
    const temporary = within(document.body).getByRole("region", { name: "Temporary chats" });
    expect(temporary.closest(".ws-group")).toBeNull();
    expect(temporary.querySelector(".drawer-group, .ws-group-project")).toBeNull();
    expect(temporary.querySelector(".task-item.active")?.textContent).toContain("Mac");
    expect(within(temporary).getByText("Local")).toBeTruthy();
    expect(within(temporary).getByTitle("New conversation")).toBeTruthy();
    const projects = within(document.body).getByRole("region", { name: "Projects" });
    expect(
      projects.compareDocumentPosition(temporary) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(projects.textContent).toContain("TaskP");
    recv({ type: "hosts_update", hosts: [hosts[0]] });
    expect(temporary.querySelector(".task-item.active")?.textContent).toContain("m1");
    expect(temporary.querySelector(".task-item.active")?.textContent).toContain("offline");
    fireEvent.click(within(temporary).getByRole("button", { name: /Fold temporary chats/i }));
    expect(temporary.querySelector(".task-item")).toBeNull();
    expect(projects.textContent).toContain("TaskP");
  });

  it("launches a conversation on the chosen device and never silently replaces an offline choice", () => {
    const { sock, recv } = boot([task("here")], [], "here");
    fireEvent.click(within(document.body).getByRole("button", { name: "Devices · Local" }));
    const devices = within(within(document.body).getByRole("dialog", { name: "Devices" }));
    expect(devices.getByText("Current chat")).toBeTruthy();
    fireEvent.click(devices.getByRole("button", { name: "New chat on Mac" }));
    const dialog = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    expect(dialog.getByLabelText<HTMLSelectElement>("Device").value).toBe("m1");
    fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "claude-opus" } });
    recv({ type: "hosts_update", hosts: [hosts[0]] });
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    recv({ type: "hosts_update", hosts });
    fireEvent.click(dialog.getByRole("button", { name: "Start" }));
    expect(sock.frames().filter((f) => f.type === "create_task")).toEqual([
      { type: "create_task", name: "Temporary conversation", hostId: "m1", model: "claude-opus" },
    ]);
  });

  it("creates a remote worker from Devices with the current project and offers no cross-library action", () => {
    const lead = task("tlead", { projectLink: { projectId: "tp1", role: "lead" } });
    const { sock, recv } = boot([lead, task("other", { hostId: "m1" })], [taskProject()], "tlead");
    fireEvent.click(within(document.body).getByRole("button", { name: "Devices · Local" }));
    const devices = within(within(document.body).getByRole("dialog", { name: "Devices" }));
    const worker = { name: "New worker on Mac" };
    recv({ type: "workspace_updated", workspace: { ...lead, portable: true } });
    expect(devices.queryByRole("button", worker)).toBeNull();
    recv({ type: "workspace_updated", workspace: { ...lead, portable: false } });
    fireEvent.click(devices.getByRole("button", worker));
    const dialog = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    expect(dialog.getByLabelText<HTMLSelectElement>("Device").value).toBe("m1");
    fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dialog.getByRole("button", { name: "Start" }));
    expect(sock.frames().filter((f) => f.type === "create_task")).toEqual([
      { type: "create_task", name: "Worker", hostId: "m1", model: "claude-opus", projectId: "tp1" },
    ]);
  });
  it("explains missing shared folders before granting a file search", () => {
    const agent = {
      id: "alice",
      name: "Alice",
      model: "claude-opus",
      avatar: "a",
      color: "blue",
      isDefault: true,
    };
    const { sock, recv } = boot([task("t1", { agents: [agent] })], [], "t1");
    const button = document.querySelector<HTMLButtonElement>(
      '.rail-btn[title="Allow file search"]',
    );
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    const dialog = within(
      document.querySelector('[aria-label="Allow task search"]') as HTMLElement,
    );
    expect(dialog.getByRole("status").textContent).toContain("No shared folders on online devices");
    const allow = dialog.getByRole<HTMLButtonElement>("button", { name: "Allow once" });
    expect(allow.disabled).toBe(true);
    fireEvent.click(allow);
    expect(sock.frames().some((f) => f.type === "grant_task_search")).toBe(false);

    const folder = {
      id: "books",
      label: "Books",
      version: "593a87e1-7208-40bc-ab1c-ef95f878cde6",
    };
    recv({ type: "hosts_update", hosts: [hosts[0], { ...hosts[1], shares: [folder] }] });
    expect(dialog.queryByText(/No shared folders on online devices/)).toBeNull();
    fireEvent.change(dialog.getByLabelText("Mac"), { target: { value: folder.id } });
    fireEvent.click(allow);
    expect(sock.frames()).toContainEqual({
      type: "grant_task_search",
      requestId: 1,
      workspaceId: "t1",
      agentId: agent.id,
      targets: [{ device: "m1", share: folder.id, version: folder.version }],
    });
  });

  it("keeps the selected folders and member visible across devices and flags a replaced share", () => {
    const agent = {
      id: "a",
      name: "Alice",
      model: "claude-opus",
      avatar: "a",
      color: "blue",
      isDefault: true,
    };
    const { recv, sock } = boot([task("solo", { agents: [agent] })], [], "solo");
    const share = { id: "docs", label: "Docs", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    recv({ type: "hosts_update", hosts: hosts.map((h) => ({ ...h, shares: [share] })) });
    fireEvent.click(document.querySelector(".conversation-device")!);
    fireEvent.click(within(document.body).getByRole("button", { name: "Search across devices" }));
    const dialog = within(within(document.body).getByRole("dialog", { name: "Allow task search" }));
    for (const host of hosts)
      fireEvent.change(dialog.getByLabelText(host.label), { target: { value: "docs" } });
    expect(sock.frames().some((f) => f.type === "grant_task_search")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "Allow once" }));
    const scopes = within(document.body).getByRole("group", { name: "Selected folders" });
    expect(scopes.textContent).toContain("Local · Docs");
    expect(scopes.textContent).toContain("Mac · Docs");
    expect(document.querySelector(".task-access [role=status]")?.textContent).toContain("Alice");
    recv({
      type: "hosts_update",
      hosts: [
        { ...hosts[0], shares: [share] },
        { ...hosts[1], shares: [{ ...share, label: "Other", version: "new" }] },
      ],
    });
    expect(scopes.textContent).toContain("Mac · docs · unavailable");
    expect(scopes.textContent).not.toContain("Other");
    fireEvent.click(within(document.body).getByText("Revoke"));
    expect(sock.frames().filter((f) => f.type === "grant_task_search")).toHaveLength(1);
    expect(sock.frames().filter((f) => f.type === "cancel_task_search")).toHaveLength(1);
  });

  it("shows progress before the workspace list arrives and then reveals the start page", () => {
    const previous = location.href;
    history.replaceState(null, "", "#/");
    try {
      const ui = render(<App />);
      const sock = FakeSocket.instances.at(-1)!;
      expect(ui.getByText("Connecting to center…", { selector: "[role=status]" })).toBeTruthy();
      expect(ui.queryByRole("button", { name: /New conversation/ })).toBeNull();
      act(() => sock.open());
      expect(ui.getByText("Loading workspaces…", { selector: "[role=status]" })).toBeTruthy();
      act(() =>
        sock.receive({
          type: "init",
          workspaces: [],
          config: { presets: [], models, commands: [], hosts: {} },
          hosts,
          projects: [],
        }),
      );
      expect(ui.queryByText("Loading workspaces…")).toBeNull();
      expect(ui.getByRole("button", { name: /New conversation/ })).toBeTruthy();
    } finally {
      history.replaceState(null, "", previous);
    }
  });

  it("keep a task to pure chat and upgrade it to a project by name", () => {
    const t = task("t1", { git: { branch: "main", dirty: 1, ahead: 0, behind: 0 } });
    const { sock, recv } = boot([t], [], "t1");
    expect(document.querySelector(".rail-btn")).toBeNull();
    expect(document.querySelector(".btn-attach")).toBeNull();
    expect(document.querySelector(".ws-info-item")).toBeNull();
    expect(document.querySelector(".folder-activity")).toBeNull();
    expect(document.querySelector(".panel-title")?.textContent).toBe("t1");

    fireEvent.click(document.querySelector(".ws-upgrade-btn")!);
    const dialog = within(
      document.querySelector('[aria-label="Upgrade to project"]') as HTMLElement,
    );
    fireEvent.change(dialog.getByLabelText("Project name"), { target: { value: "Study" } });
    fireEvent.click(dialog.getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({
      type: "promote_task",
      workspaceId: "t1",
      name: "Study",
    });
    expect(document.querySelector('[aria-label="Upgrade to project"]')).toBeNull();

    // The server turns it into a project, keeping the workspace id, and pushes
    // the new project state when the upgrade lands.
    recv({ type: "project_updated", project: taskProject({ id: "p1" }) });
    recv({
      type: "workspace_updated",
      workspace: { ...t, projectLink: { projectId: "p1", role: "lead" as const } },
    });
    frame();
    expect(document.querySelector(".ws-upgrade-btn")).toBeNull();
    expect(document.querySelector(".ws-group-project")).not.toBeNull();
  });

  it("cancels an upgrade without sending and upgrades without renaming", () => {
    const t = task("t1");
    const { sock } = boot([t], [], "t1");
    fireEvent.click(document.querySelector(".ws-upgrade-btn")!);
    const dialog = () =>
      within(document.querySelector('[aria-label="Upgrade to project"]') as HTMLElement);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(document.querySelector('[aria-label="Upgrade to project"]')).toBeNull();
    expect(sock.frames().some((f) => f.type === "promote_task")).toBe(false);

    fireEvent.click(document.querySelector(".ws-upgrade-btn")!);
    fireEvent.click(dialog().getByRole("button", { name: "Upgrade" }));
    expect(sock.frames()).toContainEqual({ type: "promote_task", workspaceId: "t1", name: "t1" });
  });

  it("keeps the conversation name when the project name is cleared", () => {
    const { sock } = boot([task("Study")], [], "Study");
    fireEvent.click(document.querySelector(".ws-upgrade-btn")!);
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

  it("ignores pasted images in a temporary conversation", () => {
    boot([task("t1")], [], "t1");
    const dt = {
      items: [
        {
          kind: "file",
          type: "image/png",
          getAsFile: () => new File(["img"], "shot.png", { type: "image/png" }),
        },
      ],
    };
    fireEvent.paste(document.querySelector("textarea.chat-input")!, {
      clipboardData: dt as unknown as DataTransfer,
    });
    expect(document.querySelector(".image-preview-strip")).toBeNull();
  });

  it("starts one from the start page and lists it under Temporary", () => {
    const { sock, recv } = boot([], [], "");
    fireEvent.click(document.querySelector(".start-entry")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    fireEvent.change(dlg.getByLabelText("Device"), { target: { value: "local" } });
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Temporary conversation",
      hostId: "local",
      model: "claude-opus",
    });
    expect(document.querySelector('[aria-label="New conversation"]')).toBeNull();

    recv({ type: "workspace_created", workspace: task("t2") });
    frame();
    expect(document.querySelector(".ws-group-label")?.textContent).toContain("Temporary");
    expect(
      [...document.querySelectorAll(".task-item .task-name-text")].map((e) => e.textContent),
    ).toEqual(["t2"]);
  });

  it("submits the chosen effort and restores it for a new conversation on the same device", () => {
    const { sock } = boot([], [], "");
    const open = () => {
      fireEvent.click(document.querySelector(".start-entry")!);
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

  it("closes a files deep link instead of showing the panel", () => {
    const original = location.href;
    history.replaceState(null, "", "#/workspace/t1/files");
    try {
      const { recv } = boot([task("t1")], [], "t1");
      recv({ type: "workspace_messages", workspaceId: "t1", messages: [], hasMore: false });
      frame();
      expect(document.querySelector(".dir-view")).toBeNull();
      expect(document.querySelector(".rail-btn")).toBeNull();
    } finally {
      history.replaceState(null, "", original);
    }
  });

  it("sends the selected Codex model and effort for a temporary conversation", () => {
    const { sock } = boot([], [], "");
    fireEvent.click(document.querySelector(".start-entry")!);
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

  it("offers only Claude and Codex models when adding an agent to a task", async () => {
    const original = location.href;
    history.replaceState(null, "", "#/workspace/t1/add-agent");
    try {
      boot([task("t1")], [], "t1");
      fireEvent.click(document.querySelector(".dialog .model-picker-trigger") as HTMLElement);
      await act(async () => {});
      expect(document.querySelector('.model-picker-group[data-backend="claude"]')).not.toBeNull();
      expect(document.querySelector('.model-picker-group[data-backend="codex"]')).not.toBeNull();
      expect(document.querySelector('.model-picker-group[data-backend="cursor"]')).toBeNull();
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

  it("keeps project identity separate from the device and the temporary group", () => {
    const projects = ["Alpha", "Beta"].map((id) =>
      taskProject({ id, name: id, leadWorkspaceId: id + "-lead", hostId: "local" }),
    );
    const { sock } = boot(
      [
        task("solo"),
        ...projects.map((p) =>
          task(p.leadWorkspaceId!, { projectLink: { role: "lead", projectId: p.id } }),
        ),
      ],
      projects,
      "solo",
    );
    for (const title of ["New session in Beta", "New conversation", "New session in Alpha"]) {
      fireEvent.click(document.querySelector(`.ws-group-add[title^="${title}"]`)!);
      const dialog = within(
        document.querySelector('[aria-label="New conversation"]') as HTMLElement,
      );
      fireEvent.change(dialog.getByLabelText("Device"), { target: { value: "local" } });
      fireEvent.change(dialog.getByLabelText("Model"), { target: { value: "claude-opus" } });
      fireEvent.click(dialog.getByRole("button", { name: "Start" }));
    }
    expect(
      sock
        .frames()
        .filter((f) => f.type === "create_task")
        .map((f) => f.projectId),
    ).toEqual(["Beta", undefined, "Alpha"]);
  });

  it("binds one search to the selected peer and folder and cancels on request", () => {
    const alice = {
      id: "a",
      name: "Alice",
      model: "claude-opus",
      avatar: "a",
      color: "blue",
      isDefault: true,
    };
    const { sock, recv } = boot(
      [task("search", { agents: [alice, { ...alice, id: "b", name: "Bob", isDefault: false }] })],
      [],
      "search",
    );
    const share = { id: "books", label: "Books", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    recv({ type: "hosts_update", hosts: [hosts[0], { ...hosts[1], shares: [share] }] });
    fireEvent.click(document.querySelector('.rail-btn[title="Allow file search"]')!);
    const d = within(document.querySelector('[aria-label="Allow task search"]') as HTMLElement);
    fireEvent.change(d.getByLabelText("Agent"), { target: { value: "b" } });
    fireEvent.change(d.getByLabelText("Mac"), { target: { value: "books" } });
    fireEvent.click(d.getByRole("button", { name: "Allow once" }));
    expect(sock.frames()).toContainEqual({
      type: "grant_task_search",
      requestId: 1,
      workspaceId: "search",
      agentId: "b",
      targets: [{ device: "m1", share: "books", version: share.version }],
    });
    expect(sock.frames().some((f) => f.type === "send_message")).toBe(false);
    const ready = {
      type: "task_search_status",
      requestId: 1,
      workspaceId: "search",
      agentId: "b",
      state: "ready",
    };
    recv({ ...ready, agentId: "a" });
    expect(document.querySelector(".task-access")?.textContent).toContain("Requesting");
    recv(ready);
    expect(document.querySelector(".task-access")?.textContent).toContain("Bob");
    fireEvent.click(document.querySelector(".task-access button")!);
    expect(sock.frames()).toContainEqual({ type: "cancel_task_search" });
    recv(ready);
    expect(document.querySelector(".task-access")).toBeNull();
  });
  it.each(["done", "failed"] as const)(
    "keeps completed matches when retrying a missing device ends with %s",
    async (outcome) => {
      const alice = {
        id: "a",
        name: "Alice",
        model: "claude-opus",
        avatar: "a",
        color: "blue",
        isDefault: true,
      };
      const { sock, recv } = boot([task("s", { agents: [alice] })], [], "s");
      const share = {
        id: "books",
        label: "Books",
        version: "593a87e1-7208-40bc-ab1c-ef95f878cde6",
      };
      recv({
        type: "hosts_update",
        hosts: [
          ...hosts.map((h) => ({ ...h, type: "remote", shares: [share] })),
          { id: "ubuntu", label: "Linux", type: "remote", connected: true, pdfImages: true },
        ],
      });
      fireEvent.click(document.querySelector('.rail-btn[title="Allow file search"]')!);
      const d = within(document.querySelector('[aria-label="Allow task search"]') as HTMLElement);
      for (const label of ["Local", "Mac"])
        fireEvent.change(d.getByLabelText(label), { target: { value: "books" } });
      fireEvent.click(d.getByRole("button", { name: "Allow once" }));
      const file = "books/story.pdf";
      const load = vi.fn((url: string) =>
        Promise.resolve(Response.json({ kind: "binary", path: file, size: 100, ref: url })),
      );
      vi.stubGlobal("fetch", load);
      const status = { type: "task_search_status", requestId: 1, workspaceId: "s", agentId: "a" };
      recv({
        ...status,
        state: "done",
        runs: [
          {
            device: "local",
            status: "done",
            result: {
              partial: false,
              files: [{ path: file, size: 100, modified: 42, revision: "a".repeat(64) }],
            },
          },
          { device: "m1", status: "offline" },
        ],
      });
      recv({ ...status, state: "closed" });
      const section = within(document.querySelector(".task-access") as HTMLElement);
      expect(section.getByRole("status").textContent).toContain("Partial results");
      expect(load).not.toHaveBeenCalled();
      fireEvent.click(document.querySelector(".task-results summary")!);
      expect(section.getByText("Extract images")).toBeTruthy();
      await act(async () => {
        fireEvent.click(section.getByText(file));
        await Promise.resolve();
      });
      expect(load).toHaveBeenCalledTimes(1);
      const request = new URL(load.mock.calls[0][0], document.baseURI);
      expect(Object.fromEntries(request.searchParams)).toEqual({
        device: "local",
        share: "books",
        version: share.version,
        revision: "a".repeat(64),
        path: file,
      });
      fireEvent.click(document.querySelector(".device-files-heading button")!);
      fireEvent.click(section.getByText("Retry missing devices"));
      const retry = within(
        document.querySelector('[aria-label="Allow task search"]') as HTMLElement,
      );
      expect(retry.queryByLabelText("Local")).toBeNull();
      fireEvent.click(retry.getByRole("button", { name: "Allow once" }));
      expect(sock.frames()).toContainEqual({
        type: "grant_task_search",
        requestId: 2,
        workspaceId: "s",
        agentId: "a",
        targets: [{ device: "m1", share: "books", version: share.version }],
      });
      recv({ ...status, state: "closed" });
      const retried = { ...status, requestId: 2 };
      if (outcome === "failed") {
        recv({ ...retried, state: "closed" });
        recv({ ...retried, state: "failed", error: "Agent is busy" });
        expect(section.getByText("Retry missing devices")).toBeTruthy();
      } else {
        recv({
          ...retried,
          state: "done",
          runs: [{ device: "m1", status: "done", result: { partial: false, files: [] } }],
        });
      }
      expect(document.querySelector(".task-results")?.textContent).toContain(file);
      expect(document.querySelector(".task-result .btn-secondary")).toBeNull();
      expect(document.querySelector(".task-results")?.textContent).toContain(
        "Search again to extract images",
      );
      recv({
        type: "hosts_update",
        hosts: hosts.map((h) => ({ ...h, shares: [{ ...share, version: "new" }] })),
      });
      expect(document.querySelector<HTMLButtonElement>(".task-results button")?.disabled).toBe(
        true,
      );
    },
  );

  it("requires two user grants to send a selected PDF and keeps returned images out of chat", () => {
    const alice = {
      id: "a",
      name: "Alice",
      model: "claude-opus",
      avatar: "a",
      color: "blue",
      isDefault: true,
    };
    const { sock, recv } = boot([task("s", { agents: [alice] })], [], "s");
    const share = { id: "books", label: "Books", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
    recv({
      type: "hosts_update",
      hosts: [
        hosts[0],
        { ...hosts[1], shares: [share] },
        { id: "ubuntu", label: "Laptop", connected: true, type: "remote", pdfImages: true },
      ],
    });
    fireEvent.click(document.querySelector('.rail-btn[title="Allow file search"]')!);
    const d = within(document.querySelector('[aria-label="Allow task search"]') as HTMLElement);
    fireEvent.change(d.getByLabelText("Mac"), { target: { value: "books" } });
    fireEvent.click(d.getByRole("button", { name: "Allow once" }));
    const revision = "c".repeat(64);
    recv({
      type: "task_search_status",
      requestId: 1,
      workspaceId: "s",
      agentId: "a",
      state: "done",
      runs: [
        {
          device: "m1",
          status: "done",
          result: {
            partial: false,
            files: [{ path: "book.pdf", size: 320, modified: 42, revision }],
          },
        },
      ],
    });
    fireEvent.click(document.querySelector(".task-results summary")!);
    fireEvent.click(document.querySelector(".task-result .btn-secondary")!);
    const dialog = within(document.querySelector('[aria-label="Extract images"]') as HTMLElement);
    fireEvent.click(dialog.getByRole("radio"));
    const check = dialog.getAllByRole("checkbox");
    fireEvent.click(check[0]);
    const submit = dialog.getByRole("button", { name: "Extract images" });
    fireEvent.click(submit);
    expect(sock.frames().some((m) => m.type === "extract_images")).toBe(false);
    fireEvent.click(check[1]);
    fireEvent.click(submit);
    expect(sock.frames()).toContainEqual({
      type: "extract_images",
      requestId: 1,
      workspaceId: "s",
      agentId: "a",
      device: "m1",
      revision,
      destination: "ubuntu",
      allowRead: true,
      allowExtract: true,
    });
    const completed = {
      type: "task_pdf_status",
      destination: "ubuntu",
      state: "done",
      result: { images: ["iVBORw0KGgo="], partial: false },
    };
    recv({ ...completed, requestId: 2 });
    expect(document.querySelector(".task-output a")).toBeNull();
    recv({ ...completed, requestId: 1 });
    expect(document.querySelector(".task-output a")?.getAttribute("download")).toBe("image-1.png");
    expect(sock.frames().some((m) => m.type === "send_message")).toBe(false);
    fireEvent.click(document.querySelector(".task-access > button")!);
    recv({ ...completed, requestId: 1 });
    expect(document.querySelector(".task-output")).toBeNull();
  });
  it("preselects the project's device and lets a worker start on another center device", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const worker = task("tw1", {
      name: "worker one",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "worker" },
    });
    const { sock } = boot([lead, worker], [taskProject()], "tlead");
    const open = () => {
      fireEvent.click(document.querySelector(".ws-group-add")!);
      return within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    };
    const dlg = open();
    expect(dlg.getByText("New worker")).toBeTruthy();
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "local", "m1"]);
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Worker",
      hostId: "m1",
      model: "claude-opus",
      projectId: "tp1",
    });

    const second = open();
    fireEvent.change(second.getByLabelText("Device"), { target: { value: "local" } });
    fireEvent.change(second.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(second.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Worker",
      hostId: "local",
      model: "claude-opus",
      projectId: "tp1",
    });
  });

  it("offers only the lead's own device to a worker of a portable project", () => {
    const lead = ws("tlead", {
      name: "Lib · lead",
      cwd: "",
      hostId: "m1",
      portable: true,
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock } = boot([lead], [taskProject()], "tlead");
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "m1"]);
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Worker",
      hostId: "m1",
      model: "claude-opus",
      projectId: "tp1",
    });
  });

  it("keeps identifiable portable libraries out of a center project's worker choices", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const lib = ws("lib", { name: "Shelf", hostId: "m2", portable: true });
    boot([lead, lib], [taskProject()], "tlead", [
      hosts[0],
      hosts[1],
      { id: "m2", label: "Shelf", type: "remote" as const, connected: true, taskChat: true },
    ]);
    const header = [...document.querySelectorAll(".ws-group-header.ws-group-project")].find(
      (h) => h.querySelector(".ws-group-label")?.textContent === "TaskP",
    )!;
    fireEvent.click(header.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "local", "m1"]);
  });

  it("keeps the dialog on the project's offline device without switching or submitting", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot([lead], [taskProject()], "tlead");
    recv({ type: "hosts_update", hosts: [hosts[0], { ...hosts[1], connected: false }] });
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect(dlg.getByText("Mac · unavailable")).toBeTruthy();
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
    fireEvent.change(device, { target: { value: "local" } });
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Worker",
      hostId: "local",
      model: "claude-opus",
      projectId: "tp1",
    });
  });

  it("does not switch to another device when the project's device disappears", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot([lead], [taskProject()], "tlead");
    recv({ type: "hosts_update", hosts: [hosts[0]] });
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect(dlg.getByText("m1 · unavailable")).toBeTruthy();
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
    fireEvent.change(device, { target: { value: "local" } });
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames()).toContainEqual({
      type: "create_task",
      name: "Worker",
      hostId: "local",
      model: "claude-opus",
      projectId: "tp1",
    });
  });

  it("disables a worker dialog instead of falling back to all hosts when its project is deleted", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot([lead], [taskProject()], "tlead");
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    recv({ type: "project_deleted", projectId: "tp1" });
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "m1"]);
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
  });

  it("disables a worker dialog when its project is archived", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot([lead], [taskProject()], "tlead");
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    recv({ type: "project_updated", project: { ...taskProject(), archivedAt: NOW } });
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "m1"]);
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
  });

  it("disables a worker dialog when its lead disappears", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const { sock, recv } = boot([lead], [taskProject()], "tlead");
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
    recv({ type: "workspace_deleted", workspaceId: "tlead" });
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("m1");
    expect([...device.options].map((o) => o.value)).toEqual(["", "m1"]);
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
  });

  it("offers nothing for a task project without a lead", () => {
    const worker = task("tw1", {
      name: "worker one",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "worker" },
    });
    const { sock } = boot([worker], [taskProject({ leadWorkspaceId: null })], "tw1");
    fireEvent.click(document.querySelector(".ws-group-add")!);
    const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
    const device = dlg.getByLabelText<HTMLSelectElement>("Device");
    expect(device.value).toBe("");
    expect([...device.options].map((o) => o.value)).toEqual([""]);
    expect(dlg.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
    fireEvent.click(dlg.getByRole("button", { name: "Start" }));
    expect(sock.frames().some((f) => f.type === "create_task")).toBe(false);
  });

  it("keeps its group with the lead above its workers", () => {
    const lead = ws("tlead", {
      name: "TaskP · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    const worker = task("tw1", {
      name: "worker one",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "worker" },
    });
    boot([lead, worker], [taskProject()], "tw1");
    expect(document.querySelector(".ws-group-header.ws-group-project")).not.toBeNull();
    expect(document.querySelector(".ws-group-label")?.textContent).toBe("TaskP");
    const rows = [...document.querySelectorAll(".ws-group-items .task-name-text")].map(
      (e) => e.textContent,
    );
    expect(rows).toEqual(["worker one"]);
  });
});

describe("expressive themes", () => {
  function inBloom() {
    localStorage.setItem("agent-team.appearance", JSON.stringify({ theme: "bloom" }));
    return startAppearance();
  }
  function outOfBloom(stop: () => void) {
    localStorage.setItem("agent-team.appearance", JSON.stringify({ theme: "one-dark" }));
    fireEvent(window, new StorageEvent("storage", { key: "agent-team.appearance" }));
    stop();
  }

  it("keeps the upgrade entry in Bloom", async () => {
    const stop = inBloom();
    await appearanceReady();
    try {
      boot([task("t1")], [], "t1");
      expect(document.documentElement.dataset.layout).toBe("expressive");
      expect(document.querySelector(".ws-upgrade-btn")).not.toBeNull();
    } finally {
      outOfBloom(stop);
    }
  });

  it("starts a worker from the project's + in Bloom", async () => {
    const stop = inBloom();
    await appearanceReady();
    const lead = ws("lead1", {
      name: "One · lead",
      cwd: "",
      hostId: "m1",
      projectLink: { projectId: "tp1", role: "lead" },
    });
    try {
      const { sock } = boot(
        [lead],
        [taskProject({ id: "tp1", name: "One", leadWorkspaceId: "lead1" })],
        "lead1",
      );
      const header = [...document.querySelectorAll(".ws-group-header.ws-group-project")].find(
        (h) => h.querySelector(".ws-group-label")?.textContent === "One",
      )!;
      fireEvent.click(header.querySelector(".ws-group-add")!);
      const dlg = within(document.querySelector('[aria-label="New conversation"]') as HTMLElement);
      fireEvent.change(dlg.getByLabelText("Model"), { target: { value: "claude-opus" } });
      fireEvent.click(dlg.getByRole("button", { name: "Start" }));
      expect(sock.frames()).toContainEqual({
        type: "create_task",
        name: "Worker",
        hostId: "m1",
        model: "claude-opus",
        projectId: "tp1",
      });
    } finally {
      outOfBloom(stop);
    }
  });
});

describe("ordinary workspaces", () => {
  it("keep Files, Changes, git and upload", () => {
    boot([ws("w1", { git: { branch: "main", dirty: 0, ahead: 0, behind: 0 } })], [], "w1");
    expect(document.querySelectorAll(".header-rail .rail-btn").length).toBe(2);
    expect(document.querySelector(".rail-btn[title='Files']")).not.toBeNull();
    expect(document.querySelector(".rail-btn[title='Changes']")).not.toBeNull();
    expect(document.querySelector(".btn-attach")).not.toBeNull();
    expect(document.querySelector(".ws-info-branch")).not.toBeNull();
    expect(document.querySelector(".ws-upgrade-btn")).toBeNull();
  });
});
