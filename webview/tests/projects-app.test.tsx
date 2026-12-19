import "./loadThemes";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent, cleanup } from "@testing-library/react";
import { startAppearance, updateAppearance } from "../src/appearance";
import { App } from "../src/App";
import type { Message, Project, Workspace } from "../src/state/useServer";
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

const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "clice",
  root: "/repo/clice",
  leadWorkspaceId: "lead",
  createdAt: NOW - 10_000,
  objectives: [],
  ...over,
});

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
  lastMessageAt: NOW - 3000,
});

const fromMsg = (from: Message["from"]): Message => ({
  id: "m1",
  kind: "user",
  agentId: null,
  content: "do it",
  timestamp: NOW - 1000,
  status: "done",
  from,
});

function boot(workspaces: Workspace[], projects: Project[], active: string) {
  localStorage.setItem("activeWsId", active);
  render(<App />);
  const sock = FakeSocket.instances.at(-1)!;
  const recv = (f: unknown) => act(() => sock.receive(f));
  act(() => sock.open());
  recv({
    type: "init",
    workspaces,
    config: { presets: [], models: [], commands: [], hosts: {} },
    hosts: [],
    projects,
  });
  return { sock, recv };
}

const frame = () =>
  act(() => {
    vi.advanceTimersByTime(20);
  });
const title = () => document.querySelector(".panel-title")!.textContent;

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

describe("opening a project session from a link", () => {
  it("re-expands its collapsed folder group", () => {
    const other = ws("other", { lastMessageAt: NOW });
    const plain = ws("plain", { cwd: "/repo/plain" });
    localStorage.setItem("wsGroupOverrides", JSON.stringify({ "/repo/plain": false }));
    const { recv } = boot([other, plain], [], "other");
    recv({
      type: "workspace_messages",
      workspaceId: "other",
      messages: [fromMsg({ workspaceId: "plain", name: "plain", role: "worker" })],
    });
    frame();
    fireEvent.click(document.querySelector(".from-author")!);
    frame();
    expect(title()).toMatch(/^plain/);
    expect(document.querySelector(".task-item.active")).not.toBeNull();
  });

  it("re-expands its collapsed project group", () => {
    const other = ws("other", { lastMessageAt: NOW });
    localStorage.setItem("wsGroupOverrides", JSON.stringify({ "project:p1": false }));
    const { recv } = boot([other, lead, worker], [project()], "other");
    recv({
      type: "workspace_messages",
      workspaceId: "other",
      messages: [fromMsg({ workspaceId: "w1", name: "modules", role: "worker" })],
    });
    frame();
    fireEvent.click(document.querySelector(".from-author")!);
    frame();
    expect(title()).toMatch(/^modules/);
    expect(document.querySelector(".task-item.active")).not.toBeNull();
    expect(JSON.parse(localStorage.getItem("wsGroupOverrides")!)).toEqual({ "project:p1": true });
  });
});

describe("a sender that no longer exists", () => {
  it("stays put and says so instead of jumping to an unrelated workspace", () => {
    const other = ws("other", { name: "unrelated", lastMessageAt: NOW });
    const { recv } = boot([other, worker], [project({ leadWorkspaceId: null })], "w1");
    recv({
      type: "workspace_messages",
      workspaceId: "w1",
      messages: [fromMsg({ workspaceId: "gone-lead", name: "clice", role: "lead" })],
    });
    frame();
    expect(title()).toMatch(/^modules/);
    const sender = document.querySelector(".from-author") as HTMLButtonElement;
    expect(sender.tagName).toBe("BUTTON");
    fireEvent.click(sender);
    frame();
    expect(title()).toMatch(/^modules/);
    expect(document.querySelector(".info-toast")!.textContent).toBe(
      "That session no longer exists.",
    );
  });
});

describe("purging archived workspaces", () => {
  it("counts what a Clear deletes: a project's archived sessions but never its lead, or those in no project", () => {
    const archivedLead = { ...lead, archivedAt: NOW - 100 };
    const archivedWorker = { ...worker, archivedAt: NOW - 100 };
    const archivedPlain = ws("old", { archivedAt: NOW - 100 });
    const live = ws("live", { lastMessageAt: NOW });
    boot([live, archivedLead, archivedWorker, archivedPlain], [project()], "live");
    const body = () => document.querySelector(".dialog-body")!.textContent;
    // Each Clear comes with the archived list it clears.
    fireEvent.click(document.querySelector(".ws-archive-toggle")!);
    fireEvent.click(document.querySelector(".ws-archived-header")!);
    fireEvent.click(document.querySelector('[title="Delete the archived sessions of clice"]')!);
    expect(body()).toBe(
      "Permanently delete the 1 archived session(s) of clice, with their message history and logs.",
    );
    fireEvent.click(document.querySelector(".dialog .btn-secondary")!);
    fireEvent.click(
      document.querySelector('[title="Delete the archived workspaces that belong to no project"]')!,
    );
    expect(body()).toBe(
      "Permanently delete the 1 archived session(s) that belong to no project, with their message history and logs.",
    );
  });
});

describe("parallel work in a shared folder", () => {
  const active = {
    id: "a",
    name: "Alice",
    model: "claude",
    avatar: "A",
    color: "#666",
    isDefault: true,
    busy: true,
  };
  const hint = () => document.querySelector(".panel-header .folder-activity")?.textContent;
  it("uses the execution device, exact folder and live agent state without submitting anything", () => {
    const here = { ...lead, cwd: "D:\\Code\\Book", agents: [active] };
    const other = { ...worker, cwd: "d:/code/book/", agents: [{ ...active, busy: false }] };
    const { sock, recv } = boot(
      [
        here,
        other,
        ws("remote", { hostId: "remote", cwd: here.cwd, agents: [active] }),
        ws("nested", { cwd: "D:/Code/Book/wt", agents: [active] }),
        ws("sibling", { cwd: "D:/Code/Books", agents: [active] }),
        ws("archived", { cwd: here.cwd, archivedAt: NOW, agents: [active] }),
      ],
      [project()],
      here.id,
    );
    expect(hint()).toBeUndefined();
    const state = (state: string) =>
      recv({ type: "agent_state", agentId: "a", workspaceId: worker.id, state });
    state("working");
    expect(hint()).toBe("Active in this folder · modules");
    state("waiting");
    expect(hint()).toContain("modules");
    state("idle");
    expect(hint()).toBeUndefined();
    expect(sock.frames().some((f) => f.type === "send_message")).toBe(false);
  });

  it("keeps Linux path case, handles network paths and ignores a disconnected host", () => {
    const other = { ...worker, cwd: "/repo/CLICE", agents: [active] };
    const { recv } = boot([lead, other], [project()], lead.id);
    expect(hint()).toBeUndefined();
    recv({ type: "workspace_updated", workspace: { ...lead, cwd: "\\\\Media\\Shared\\book" } });
    recv({ type: "workspace_updated", workspace: { ...other, cwd: "//media/shared/book/" } });
    expect(hint()).toContain("modules");
    recv({
      type: "hosts_update",
      hosts: [{ id: "local", type: "local", label: "PC", connected: false }],
    });
    expect(hint()).toBeUndefined();
  });

  it("reports simultaneous agents in the current conversation only while both are active", () => {
    const { recv } = boot(
      [{ ...lead, agents: [active, { ...active, id: "b", name: "Isla", isDefault: false }] }],
      [project()],
      lead.id,
    );
    expect(hint()).toContain("Alice");
    expect(hint()).toContain("Isla");
    recv({ type: "agent_state", agentId: "b", workspaceId: lead.id, state: "sleeping" });
    expect(hint()).toBeUndefined();
  });
});

describe("deleting a project", () => {
  it("mentions the sessions it keeps only when there are some", () => {
    boot([lead], [project()], "lead");
    fireEvent.click(document.querySelector('[title="Delete project"]')!);
    expect(document.querySelector(".dialog-body")!.textContent).toBe(
      "Deletes its lead session, objectives and notes.",
    );
  });

  it("names a lead shown outside its project's group", () => {
    boot([lead], [], "lead");
    expect(document.querySelector(".task-item .task-name-text")!.textContent).toBe(
      "leadclice · lead",
    );
  });
});

describe("archiving from the chat header", () => {
  it("is offered for a session, not for a lead, which goes with its project", () => {
    const { sock } = boot([lead, worker], [project()], "lead");
    expect(document.querySelector(".ws-archive-btn")).toBeNull();
    fireEvent.click(
      [...document.querySelectorAll(".task-item .task-name-text")].find(
        (e) => e.textContent === "modules",
      )!,
    );
    fireEvent.click(document.querySelector(".ws-archive-btn")!);
    expect(sock.sent.map((m) => JSON.parse(m) as { type: string }).at(-1)).toMatchObject({
      type: "archive_workspace",
      workspaceId: "w1",
    });
  });
});

it.each([true, false])(
  "keeps the Bloom group device through the creation dialog and disconnection (project %s)",
  (isProject) => {
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), {
        matches: query.includes("768px") || query.includes("reduce"),
      }),
    );
    const stop = startAppearance();
    try {
      updateAppearance({ theme: "bloom" });
      const hosts = [
        { id: "local", label: "Windows", type: "local", connected: true },
        { id: "wsl", label: "Ubuntu", type: "remote", connected: true },
      ];
      const remote = isProject
        ? { ...lead, hostId: "wsl" }
        : ws("plain", { hostId: "wsl", cwd: "/repo/clice" });
      const { sock, recv } = boot(
        [remote, ws("other", { cwd: "/repo/clice" })],
        isProject ? [project({ hostId: "wsl" })] : [],
        remote.id,
      );
      recv({ type: "hosts_update", hosts });
      frame();
      const add = document.querySelector<HTMLButtonElement>(
        ".drawer-group-header.current .ws-group-add",
      )!;
      fireEvent.click(add);
      const path = document.querySelector<HTMLInputElement>(".dialog .path-field input")!;
      const host = document.querySelector<HTMLSelectElement>(".dialog select")!;
      const submit = document.querySelector<HTMLButtonElement>('.dialog button[type="submit"]')!;
      expect(path.value).toBe("/repo/clice");
      expect(host.value).toBe("wsl");
      expect(document.querySelector(".dialog-title")?.textContent).toBe(
        isProject ? "New Worker task" : "New Workspace",
      );
      recv({ type: "hosts_update", hosts: [hosts[0], { ...hosts[1], connected: false }] });
      expect(host.value).toBe("wsl");
      expect(submit.disabled).toBe(true);
      fireEvent.submit(submit.closest("form")!);
      const creates = () => sock.frames().filter((f) => f.type === "create_workspace");
      expect(creates()).toEqual([]);
      recv({ type: "hosts_update", hosts });
      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      expect(creates()).toEqual([
        { type: "create_workspace", name: "clice", path: "/repo/clice", hostId: "wsl" },
      ]);
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  },
);

describe("reporting to the lead from the chat header", () => {
  const open = (name: string) =>
    fireEvent.click(
      [...document.querySelectorAll(".task-item .task-name-text")].find(
        (e) => e.textContent === name,
      )!,
    );
  const last = (sock: FakeSocket) => JSON.parse(sock.sent.at(-1)!) as Record<string, unknown>;

  it("routes Bloom reporting to the held worker and uses the server state without switching sessions", () => {
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), {
        matches: query.includes("768px") || query.includes("reduce"),
      }),
    );
    const stop = startAppearance();
    try {
      updateAppearance({ theme: "bloom" });
      const own = ws("w2", {
        name: "mine",
        projectLink: { projectId: "p1", role: "worker", unreported: true },
      });
      const { sock, recv } = boot([lead, worker, own], [project()], "lead");
      const item = [...document.querySelectorAll(".task-item")].find(
        (el) => el.querySelector(".task-name-text")?.textContent === "mine",
      )!;
      fireEvent.keyDown(item, { key: "F10", shiftKey: true });
      const reporting = () =>
        document.querySelector<HTMLButtonElement>('.project-sheet [role="switch"]')!;
      expect(reporting().getAttribute("aria-checked")).toBe("false");
      fireEvent.click(reporting());
      expect(last(sock)).toEqual({ type: "set_reporting", workspaceId: "w2", reports: true });
      expect(reporting().getAttribute("aria-checked")).toBe("false");
      recv({
        type: "workspace_updated",
        workspace: { ...own, projectLink: { projectId: "p1", role: "worker" } },
      });
      expect(reporting().getAttribute("aria-checked")).toBe("true");
      fireEvent.click(reporting());
      expect(last(sock)).toEqual({ type: "set_reporting", workspaceId: "w2", reports: false });
      recv({ type: "workspace_updated", workspace: own });
      expect(reporting().getAttribute("aria-checked")).toBe("false");
      expect(document.querySelector(".task-item.active")?.textContent).toContain("lead");
      expect(document.querySelector(".ws-report-btn")).toBeNull();
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  });

  it("shows a session's state and switches it; a lead has none", () => {
    const own = ws("w2", {
      name: "mine",
      projectLink: { projectId: "p1", role: "worker", unreported: true },
    });
    const { sock } = boot([lead, worker, own], [project()], "lead");
    expect(document.querySelector(".ws-report-btn")).toBeNull();

    open("modules");
    const on = document.querySelector<HTMLButtonElement>(".ws-report-btn")!;
    expect(on.textContent).toBe("Reports to lead");
    expect(on.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(on);
    expect(last(sock)).toEqual({ type: "set_reporting", workspaceId: "w1", reports: false });

    open("mine");
    const off = document.querySelector<HTMLButtonElement>(".ws-report-btn")!;
    expect(off.textContent).toBe("Not reporting");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(off);
    expect(last(sock)).toEqual({ type: "set_reporting", workspaceId: "w2", reports: true });
  });
});

describe("the board page", () => {
  const withBoard = project({
    objectives: [
      {
        id: "core/modules",
        area: "core",
        title: "C++20 modules",
        goal: "Serve modules",
        status: "active",
        priority: "high",
        dependsOn: [],
        tasks: [{ id: "t1", text: "scan", state: "doing", session: "w1" }],
        decisions: [],
        sessions: ["w1"],
        updatedAt: NOW,
      },
    ],
  });

  it.each([true, false])(
    "uses the hosted project editor only on its online device (%s)",
    async (online) => {
      vi.stubEnv("MODE", "cloudflare");
      try {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Code/1.140 Electron/37");
        const request = vi.fn(() => Promise.resolve(Response.json({ kind: "dir", entries: [] })));
        vi.stubGlobal("fetch", request);
        const board = {
          ...withBoard,
          hostId: "wsl",
          objectives: [{ ...withBoard.objectives[0], goal: "Inspect src/test.ts:16" }],
        };
        const { recv } = boot([{ ...lead, hostId: "wsl" }, worker], [board], worker.id);
        recv({
          type: "hosts_update",
          hosts: [
            { id: "local", type: "remote", connected: true, label: "Windows" },
            { id: "wsl", type: "remote", connected: online, label: "Linux" },
          ],
        });
        fireEvent.click(document.querySelector('.side-rail [aria-label="Objectives of clice"]')!);
        fireEvent.click(document.querySelector(".bp-card")!);
        const ref = [...document.querySelectorAll(".file-ref, .bp-ref")].find((e) =>
          e.textContent?.includes("src/test.ts"),
        );
        expect(ref).toBeTruthy();
        fireEvent.click(ref!);
        await act(() => Promise.resolve());
        if (online)
          expect(request).toHaveBeenCalledWith(
            "api/open",
            expect.objectContaining({
              body: JSON.stringify({ project: "p1", path: "src/test.ts", line: 16 }),
            }),
          );
        else {
          expect(request).not.toHaveBeenCalledWith("api/open", expect.anything());
          expect(document.querySelector(".bp-notes, .bn-path, .bn-tree")).toBeTruthy();
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("opens over any workspace from the header or the sidebar, and closes", () => {
    boot([lead, worker], [withBoard], "w1");
    fireEvent.click(document.querySelector('.side-rail [aria-label="Objectives of clice"]')!);
    expect(document.querySelector("[role='dialog'][aria-label='clice objectives']")).not.toBeNull();
    fireEvent.click(document.querySelector(".bp-close")!);
    expect(document.querySelector(".board-page")).toBeNull();
    // Not from the sidebar: every session of the project has it in its header.
    expect(document.querySelector('.sidebar [aria-label^="Objectives"]')).toBeNull();
    expect(document.querySelector('.sidebar [title^="Objectives"]')).toBeNull();
  });

  it("opens a working session from an objective and closes itself", () => {
    boot([lead, worker], [withBoard], "lead");
    fireEvent.click(document.querySelector('.side-rail [aria-label="Objectives of clice"]')!);
    fireEvent.click(document.querySelector(".bp-card")!);
    fireEvent.click(document.querySelector(".bp-session")!);
    expect(document.querySelector(".board-page")).toBeNull();
    expect(title()).toMatch(/^modules/);
  });

  it("hands the question to the lead with the objective named in the composer", () => {
    boot([lead, worker], [withBoard], "w1");
    fireEvent.click(document.querySelector('.side-rail [aria-label="Objectives of clice"]')!);
    fireEvent.click(document.querySelector(".bp-card")!);
    fireEvent.click(document.querySelector(".bp-ask")!);
    frame();
    expect(title()).toMatch(/^clice · lead/);
    expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe(
      "About core/modules: ",
    );
  });
});

describe("the open workspace archived while in view", () => {
  it("reloads its history instead of spinning, then shows the delivered turn", () => {
    const plain = ws("plain", { lastMessageAt: NOW });
    const { sock, recv } = boot([plain], [], "plain");
    recv({ type: "workspace_messages", workspaceId: "plain", messages: [] });
    frame();
    const loads = () => sock.frames().filter((f) => f.type === "load_messages").length;
    const before = loads();
    recv({ type: "workspace_archived", workspaceId: "plain", archivedAt: NOW });
    frame();
    expect(loads()).toBe(before + 1);
    recv({ type: "workspace_messages", workspaceId: "plain", messages: [] });
    recv({ type: "workspace_unarchived", workspaceId: "plain" });
    recv({
      type: "new_message",
      workspaceId: "plain",
      message: { ...fromMsg({ workspaceId: "lead", name: "lead", role: "lead" }), id: "m2" },
    });
    frame();
    expect(document.querySelector(".history-loading")).toBeNull();
    expect(document.querySelector(".from-author")!.textContent).toBe("Lead");
  });
});

describe("quoting a delivered message", () => {
  it("names its sender, not the user", () => {
    const plain = ws("plain", { lastMessageAt: NOW });
    const { recv } = boot([plain], [], "plain");
    recv({
      type: "workspace_messages",
      workspaceId: "plain",
      messages: [
        fromMsg({ workspaceId: "w1", name: "modules", role: "worker" }),
        { id: "a1", kind: "agent", agentId: "x", content: "ok", timestamp: NOW, status: "done" },
      ],
    });
    frame();
    expect(document.querySelector(".from-author")!.textContent).toBe("modules");
  });
});

describe("a lead whose project the server could not read", () => {
  const orphan = ws("lead", {
    name: "clice · lead",
    projectLink: { projectId: "p-unreadable", role: "lead" },
  });

  it("is deleted like any workspace", () => {
    const { sock } = boot([orphan], [], "lead");
    fireEvent.click(document.querySelector('.task-item [title="Delete"]')!);
    expect(sock.frames().filter((f) => f.type === "delete_workspace")).toEqual([
      { type: "delete_workspace", workspaceId: "lead" },
    ]);
  });

  it("is purged with the other archived workspaces", () => {
    boot([{ ...orphan, archivedAt: NOW - 100 }], [], "lead");
    fireEvent.click(document.querySelector(".ws-archived-header")!);
    fireEvent.click(document.querySelector(".ws-archived-purge")!);
    expect(document.querySelector(".dialog-body")!.textContent).toBe(
      "Permanently delete the 1 archived session(s) that belong to no project, with their message history and logs.",
    );
  });
});

describe("the files panel in a project", () => {
  const fetchMock = vi.fn((url: string) => {
    const path = new URLSearchParams(url.split("?")[1]).get("path")!;
    const abs = path.startsWith("/") ? path : `/repo/clice/${path}`;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({ kind: "text", path: abs, size: 3, content: "x\n", truncated: false }),
    });
  });
  beforeEach(() => vi.stubGlobal("fetch", fetchMock));

  it.each([
    ["linux", worker.cwd],
    ["linux", lead.cwd],
    ["windows", "D:\\repo\\clice"],
  ])("opens files and changes on %s in %s", async (hostId, cwd) => {
    const remote = { ...worker, hostId, cwd };
    const file = cwd + (hostId === "windows" ? "\\" : "/") + "index.ts";
    const request = vi.fn((url: string) => {
      if (url.startsWith("api/file/raw?")) return Promise.resolve(new Response("x"));
      const q = new URLSearchParams(url.split("?")[1]);
      const path = q.get("path");
      const root = q.get("ws") === lead.id ? lead.cwd : cwd;
      if (!path) return Promise.resolve(Response.json({ top: root, files: [] }));
      if (path.endsWith("index.ts"))
        return Promise.resolve(Response.json({ kind: "text", path: file, content: "x", size: 1 }));
      return Promise.resolve(
        Response.json({
          kind: "dir",
          path: root,
          entries: [{ name: "index.ts", dir: false, size: 1 }],
        }),
      );
    });
    vi.stubGlobal("fetch", request);
    const { recv } = boot([lead, remote], [project()], lead.id);
    recv({ type: "workspace_messages", workspaceId: lead.id, messages: [], hasMore: false });
    frame();
    fireEvent.click(document.querySelector('.side-rail [aria-label="Files"]')!);
    await act(async () => {});
    const picker = () => document.querySelector<HTMLSelectElement>(".fp-roots")!;
    const choose = async (index: number) => {
      fireEvent.change(picker(), { target: { value: picker().options[index].value } });
      await act(async () => {});
    };
    expect(picker()?.options).toHaveLength(2);
    await choose(1);
    const dir = encodeURIComponent(cwd);
    expect(request.mock.calls.at(-1)![0]).toBe(`api/file?ws=w1&path=${dir}`);
    expect(picker().selectedIndex).toBe(1);
    expect(picker().options[1].textContent).toContain(hostId);
    await choose(0);
    expect(request.mock.calls.at(-1)![0]).toBe("api/file?ws=lead&path=%2Frepo%2Fclice");
    await choose(1);
    fireEvent.click(document.querySelector(".dir-entry")!);
    await act(async () => {});
    expect(picker().selectedIndex).toBe(1);
    expect(document.querySelector(".fp-path")?.textContent).toBe("index.ts");
    const raw = `api/file/raw?ws=w1&path=${encodeURIComponent(file)}`;
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:project");
    expect(document.querySelector('a[href*="file/raw"]')).toBeNull();
    expect(document.querySelectorAll("button.fp-download")).toHaveLength(1);
    fireEvent.click(document.querySelector("button.fp-download")!);
    await act(async () => {});
    expect(request.mock.calls.filter(([url]) => url.startsWith("api/file/raw?"))).toEqual([
      [raw, expect.objectContaining({ mode: "same-origin" })],
    ]);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.contexts[0]).toMatchObject({ download: "index.ts", href: "blob:project" });
    fireEvent.click(document.querySelector(".fp-toggle")!);
    await act(async () => {});
    expect(request.mock.calls.at(-1)![0]).toBe(`api/diff?ws=w1&dir=${dir}`);
  });

  it("shows each session its own file or folder, offering every folder of the project", async () => {
    const reply: Message = {
      id: "r1",
      kind: "agent",
      agentId: "a1",
      content: "See `src/x.cpp:5`.",
      timestamp: NOW - 500,
      status: "done",
    };
    const { recv } = boot([lead, worker], [project()], "lead");
    recv({ type: "workspace_messages", workspaceId: "lead", messages: [reply], hasMore: false });
    frame();
    fireEvent.click(document.querySelector(".message-content .file-ref")!);
    await act(async () => {});
    const panel = () => document.querySelector('aside[aria-label="Files"]')!;
    expect(panel().querySelector(".fp-path")!.textContent).toBe("src/x.cpp");
    expect(panel().querySelector(".fp-path")!.getAttribute("title")).toBe("/repo/clice/src/x.cpp");
    const folders = () =>
      [...panel().querySelectorAll(".fp-roots option")].map((o) => o.textContent);
    expect(folders()).toEqual(["clice", "clice-modules"]);

    const select = (name: string) =>
      fireEvent.click(
        [...document.querySelectorAll(".task-item")].find(
          (el) => el.querySelector(".task-name-text")!.textContent === name,
        )!,
      );
    select("modules");
    await act(async () => {});
    expect(title()).toContain("modules");
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("api/file?ws=w1&path=.");

    fireEvent.click(document.querySelector(".ws-group-project")!);
    await act(async () => {});
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("api/file?ws=lead&path=src%2Fx.cpp");
    expect(panel().querySelector(".fp-path")!.getAttribute("title")).toBe("/repo/clice/src/x.cpp");
  });
});

describe("files named in a delivered message", () => {
  const fetchMock = vi.fn((url: string) => {
    const q = new URLSearchParams(url.split("?")[1]);
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          kind: "text",
          path: `/${q.get("ws")}/${q.get("path")}`,
          size: 2,
          content: "x\n",
          truncated: false,
        }),
    });
  });
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  const delivered = (from: Message["from"]): Message => ({
    ...fromMsg(from),
    content: "Fixed in `src/a.ts:12`.",
  });

  it("open in the sender's folder, which may be another checkout", async () => {
    const { recv } = boot([lead, worker], [project()], "lead");
    recv({
      type: "workspace_messages",
      workspaceId: "lead",
      messages: [delivered({ workspaceId: "w1", name: "modules", role: "worker" })],
      hasMore: false,
    });
    frame();
    fireEvent.click(document.querySelector(".file-ref")!);
    await act(async () => {});
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("api/file?ws=w1&path=src%2Fa.ts");
  });

  it("stay open when the sender is another project's lead", async () => {
    const other = ws("olead", {
      name: "other · lead",
      projectLink: { projectId: "p2", role: "lead" },
    });
    const { recv } = boot(
      [lead, worker, other],
      [project(), project({ id: "p2", name: "other", leadWorkspaceId: "olead" })],
      "lead",
    );
    recv({
      type: "workspace_messages",
      workspaceId: "lead",
      messages: [delivered({ workspaceId: "olead", name: "other · lead", role: "peer" })],
      hasMore: false,
    });
    frame();
    fireEvent.click(document.querySelector(".file-ref")!);
    await act(async () => {});
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("api/file?ws=olead&path=src%2Fa.ts");
    expect(document.querySelector('aside[aria-label="Files"] .fp-path')!.textContent).toBe(
      "/olead/src/a.ts",
    );
  });
});

it("opens only the two start choices and creates a named project without an extra worker", () => {
  const { sock, recv } = boot([], [], "");
  recv({
    type: "hosts_update",
    hosts: [{ id: "desk", label: "Desk", type: "remote", connected: true }],
  });
  const entries = document.querySelectorAll(".start-entry");
  expect(Array.from(entries, (el) => el.querySelector(".start-label")?.textContent)).toEqual([
    "New conversation",
    "New project",
  ]);
  fireEvent.click(entries[1]);
  expect(location.hash).toBe("#/start/project");
  expect(document.querySelector(".dialog-title")?.textContent).toBe("New project");
  expect(document.querySelectorAll(".dialog input")).toHaveLength(2);
  fireEvent.change(document.querySelector('[placeholder="Project name"]')!, {
    target: { value: "Books" },
  });
  fireEvent.change(document.querySelector(".path-field input")!, { target: { value: "/books" } });
  fireEvent.submit(document.querySelector("form.dialog")!);
  expect(sock.frames().filter((f) => String(f.type).startsWith("create_"))).toEqual([
    { type: "create_project", name: "Books", path: "/books", hostId: "desk" },
  ]);
});

it("offers both choices from an existing conversation and never sends a legacy folder request for a task", () => {
  const { sock, recv } = boot([lead], [project()], "lead");
  recv({
    type: "hosts_update",
    hosts: [{ id: "desk", label: "Desk", type: "remote", connected: true }],
  });
  fireEvent.click(document.querySelector('[title="New workspace"]')!);
  expect(document.querySelectorAll(".start-entry")).toHaveLength(2);
  fireEvent.click(document.querySelector(".start-entry")!);
  expect(location.hash).toBe("#/start/conversation");
  expect(document.querySelector(".dialog [role=status]")?.textContent).toContain(
    "Temporary conversations are unavailable on this server.",
  );
  expect(document.querySelector<HTMLButtonElement>(".dialog [type=submit]")!.disabled).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.querySelector(".dialog")).toBeNull();
  expect(sock.frames().some((f) => String(f.type).startsWith("create_"))).toBe(false);
});

it("opens a device with no workspaces and discards a preview when its sharing grant changes", async () => {
  const folder = { id: "books", label: "Courses", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
  const host = { id: "desktop", label: "Home", type: "remote", connected: true, shares: [folder] };
  const fetchFile = vi.fn(() =>
    Promise.resolve(
      Response.json({
        kind: "text",
        path: "page.txt",
        content: "device only",
        size: 11,
        truncated: false,
      }),
    ),
  );
  vi.stubGlobal("fetch", fetchFile);
  const { sock, recv } = boot([], [], "");
  recv({ type: "hosts_update", hosts: [host] });
  fireEvent.click(document.querySelector('[aria-label="Devices"]')!);
  expect(location.hash).toBe("#/devices");
  fireEvent.click(document.querySelector(".device-share")!);
  await act(async () => {});
  expect(document.querySelector(".files-panel")?.textContent).toContain("device only");
  expect(fetchFile).toHaveBeenCalledWith(
    "api/file?device=desktop&share=books&version=" + folder.version + "&path=.",
  );
  recv({
    type: "hosts_update",
    hosts: [{ ...host, shares: [{ ...folder, version: "different" }] }],
  });
  expect(document.querySelector(".files-panel")).toBeNull();
  expect(document.querySelector(".dialog-device-files")?.textContent).toContain("unavailable");
  expect(sock.frames().map((f) => f.type)).not.toContain("create_workspace");
  expect(sock.frames().map((f) => f.type)).not.toContain("create_project");
  expect(sock.frames().map((f) => f.type)).not.toContain("send_message");
});

describe("Bloom device routing", () => {
  it.each([false, true])("creates in the selected remote group, project=%s", (isProject) => {
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), {
        matches: query.includes("768px") || query.includes("reduce"),
      }),
    );
    const stop = startAppearance();
    try {
      updateAppearance({ theme: "bloom" });
      const local = ws("local-copy", { cwd: "/repo/clice" });
      const remote = ws("remote-copy", { cwd: "/repo/clice", hostId: "wsl" });
      const { sock, recv } = isProject
        ? boot([local, { ...lead, hostId: "wsl" }, worker], [project({ hostId: "wsl" })], local.id)
        : boot([local, remote], [], local.id);
      const hosts = (connected: boolean) =>
        recv({
          type: "hosts_update",
          hosts: [
            { id: "local", label: "Windows", type: "local", connected: true },
            { id: "wsl", label: "Ubuntu", type: "remote", connected },
          ],
        });
      hosts(true);
      const rows = Array.from(document.querySelectorAll(".drawer-group"));
      const group = rows.find((row) =>
        row.textContent?.includes(isProject ? "clice · lead" : remote.name),
      );
      expect(group).toBeTruthy();
      fireEvent.click(group!.querySelector(".ws-group-add")!);
      const host = document.querySelector<HTMLSelectElement>(".dialog select")!;
      const directory = document.querySelector<HTMLInputElement>(".path-field input")!;
      const button = document.querySelector<HTMLButtonElement>('.dialog button[type="submit"]')!;
      expect(host.value).toBe("wsl");
      expect(directory.value).toBe(remote.cwd);
      fireEvent.focus(directory);
      act(() => {
        vi.advanceTimersByTime(140);
      });
      const requests = (type: string) =>
        sock.sent
          .map((s) => JSON.parse(s) as Record<string, unknown>)
          .filter((m) => m.type === type);
      expect(requests("list_dirs").at(-1)).toMatchObject({ hostId: "wsl", prefix: remote.cwd });
      hosts(false);
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(requests("create_workspace")).toEqual([]);
      hosts(true);
      expect(host.value).toBe("wsl");
      fireEvent.click(button);
      expect(requests("create_workspace")).toEqual([
        { type: "create_workspace", name: "clice", path: remote.cwd, hostId: "wsl" },
      ]);
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  });
});

it("does not offer another device's accounts or quota when a workspace loses its host", () => {
  const remote = ws("remote", { hostId: "gone" });
  const { recv } = boot([remote], [], remote.id);
  recv({ type: "system_status", cpuUsage: 12, memTotal: 1000, memUsed: 400, quota: [] });
  const windows = {
    id: "local",
    type: "local",
    label: "Windows",
    connected: true,
    accounts: ["wrong"],
    quota: [{ label: "Codex", source: "codex", fiveHour: { utilization: 0.3, resetsAt: 0 } }],
  };
  const wsl = {
    id: "gone",
    type: "remote",
    label: "Ubuntu",
    connected: true,
    accounts: ["correct"],
    quota: [],
  };
  recv({ type: "hosts_update", hosts: [windows, wsl] });
  expect(document.querySelector('[aria-label="Account"]')?.textContent).toContain("correct");
  recv({ type: "hosts_update", hosts: [windows] });
  expect(document.querySelector('[aria-label="Account"]')).toBeNull();
  expect(document.querySelector(".sidebar")?.textContent).not.toContain("Codex");
});

it.each(["project-first", "task-first"])(
  "keeps the open chat in place when it becomes the project leader (%s)",
  (order) => {
    const original = location.href;
    const peers = ["Alice", "Isla"].map((name, i) => ({
      id: "agent-" + i,
      name,
      model: "claude",
      avatar: name[0],
      color: "#444",
      isDefault: !i,
    }));
    const chat = ws("task", { name: "Reading", agents: peers });
    const quote = { id: "m1", agentId: null, content: "Keep these notes" };
    localStorage.setItem("agent-team.draft.task", "Next question");
    localStorage.setItem("agent-team.draft.quote.task", JSON.stringify(quote));
    history.replaceState(null, "", "#/workspace/task");
    try {
      const { sock, recv } = boot([chat], [], chat.id);
      recv({
        type: "workspace_messages",
        workspaceId: chat.id,
        messages: [{ ...fromMsg(undefined), ...quote }],
        hasMore: false,
      });
      frame();
      const input = document.querySelector("textarea");
      expect(input?.value).toBe("Next question");
      expect(document.querySelector(".ws-archive-btn")).not.toBeNull();
      const before = sock.frames().filter((f) => f.type === "load_messages");
      const board = {
        type: "project_updated",
        project: project({ leadWorkspaceId: chat.id, root: chat.cwd, name: "Study" }),
      };
      const promoted = {
        type: "workspace_updated",
        workspace: { ...chat, projectLink: { role: "lead", projectId: "p1" } },
      };
      for (const event of order === "project-first" ? [board, promoted] : [promoted, board]) {
        recv(event);
        frame();
        expect(document.querySelector("textarea")).toBe(input);
        expect(input?.value).toBe("Next question");
        expect(document.querySelector(".quote-bar-preview")?.textContent).toBe(quote.content);
        expect(document.querySelector(".messages")?.textContent).toContain(quote.content);
        expect(location.hash).toBe("#/workspace/task");
      }
      expect(document.querySelector(".ws-archive-btn")).toBeNull();
      expect(document.querySelectorAll(".ws-group-project")).toHaveLength(1);
      expect(sock.frames().filter((f) => f.type === "load_messages")).toEqual(before);
      expect(
        sock
          .frames()
          .filter((f) =>
            ["create_project", "create_workspace", "send_message", "set_reporting"].includes(
              String(f.type),
            ),
          ),
      ).toEqual([]);
    } finally {
      history.replaceState(null, "", original);
    }
  },
);

it("keeps the legacy worker link, draft and report choice across remounts", () => {
  const url = location.href;
  const legacy: Workspace = {
    ...worker,
    projectLink: { projectId: "p1", role: "worker", unreported: true },
  };
  const quote = { id: "m1", agentId: null, content: "original message" };
  localStorage.setItem("agent-team.draft.w1", "unsent reply");
  localStorage.setItem("agent-team.draft.quote.w1", JSON.stringify(quote));
  history.replaceState(null, "", "#/workspace/w1/message/m1");
  const verify = (sock: FakeSocket) => {
    const frames = sock.frames();
    expect(frames).toContainEqual(
      expect.objectContaining({ type: "load_messages", workspaceId: "w1" }),
    );
    expect(document.querySelector("textarea")?.value).toBe("unsent reply");
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe(quote.content);
    expect(document.querySelector(".ws-report-btn")?.getAttribute("aria-pressed")).toBe("false");
    for (const type of ["set_reporting", "create_workspace", "send_message"])
      expect(frames.map((f) => f.type)).not.toContain(type);
  };
  const mount = () => {
    const { sock, recv } = boot([lead, legacy], [project()], "lead");
    recv({
      type: "workspace_messages",
      workspaceId: "w1",
      messages: [{ ...fromMsg(undefined), ...quote }],
    });
    frame();
    return sock;
  };
  try {
    verify(mount());
    cleanup();
    verify(mount());
  } finally {
    history.replaceState(null, "", url);
  }
});
