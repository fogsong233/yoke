import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../src/App";
import {
  isAbsolutePath,
  isPosixAbsPath,
  isWindowsAbsPath,
  pathContains,
  resolveCrossDeviceFileOwner,
  resolveFileTarget,
  sameOsStyle,
  type HostLike,
  type ProjectLike,
  type WorkspaceLike,
} from "../src/core/file-target";
import type { HostInfo, Message, Project, Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";
import { mockOutbox } from "./ack-store";

describe("path classification helpers", () => {
  it("classifies Windows drive paths, UNC paths, POSIX paths, and relative paths", () => {
    expect(isWindowsAbsPath("D:\\agent-team\\foo.ts")).toBe(true);
    expect(isWindowsAbsPath("d:/agent-team/foo.ts")).toBe(true);
    expect(isWindowsAbsPath("\\\\server\\share\\file.ts")).toBe(true);
    expect(isWindowsAbsPath("//server/share/file.ts")).toBe(true);
    expect(isWindowsAbsPath("/home/dev/foo.ts")).toBe(false);
    expect(isWindowsAbsPath("notes/plan.md")).toBe(false);

    expect(isPosixAbsPath("/home/dev/foo.ts")).toBe(true);
    expect(isPosixAbsPath("/")).toBe(true);
    expect(isPosixAbsPath("//server/share/file.ts")).toBe(false);
    expect(isPosixAbsPath("\\\\server\\share\\file.ts")).toBe(false);
    expect(isPosixAbsPath("D:/agent-team/foo.ts")).toBe(false);
    expect(isPosixAbsPath("notes/plan.md")).toBe(false);

    expect(isAbsolutePath("D:/a.ts")).toBe(true);
    expect(isAbsolutePath("/a.ts")).toBe(true);
    expect(isAbsolutePath("src/a.ts")).toBe(false);
    expect(isAbsolutePath("~/notes/a.md")).toBe(false);

    expect(sameOsStyle("D:\\repo", "d:/other/file.ts")).toBe(true);
    expect(sameOsStyle("\\\\srv\\share", "C:/a.ts")).toBe(true);
    expect(sameOsStyle("/repo", "/tmp/file.ts")).toBe(true);
    expect(sameOsStyle("D:/repo", "/repo")).toBe(false);
    expect(sameOsStyle("notes/a.md", "notes/b.md")).toBe(false);
  });

  it("matches normalized prefixes with OS-appropriate case sensitivity and boundaries", () => {
    expect(pathContains("D:\\Agent-Team\\", "d:/agent-team/server/foo.ts")).toBe(true);
    expect(pathContains("D:\\agent-team", "D:/agent-team")).toBe(true);
    expect(pathContains("D:\\", "d:/agent-team/foo.ts")).toBe(true);
    expect(pathContains("D:\\agent-team", "D:\\agent-team-2\\foo.ts")).toBe(false);
    expect(pathContains("\\\\SERVER\\Share\\", "//server/share/docs/a.md")).toBe(true);

    expect(pathContains("/repo/", "/repo/src/a.ts")).toBe(true);
    expect(pathContains("/", "/etc/hosts")).toBe(true);
    expect(pathContains("/", "/")).toBe(true);
    expect(pathContains("/repo", "/repo-2/src/a.ts")).toBe(false);
    expect(pathContains("/repo", "/REPO/src/a.ts")).toBe(false);
    expect(pathContains("/repo", "D:/repo/src/a.ts")).toBe(false);
    expect(pathContains("D:/repo", "/repo/src/a.ts")).toBe(false);
    expect(pathContains("C:/repo", "repo/src/a.ts")).toBe(false);
  });

  it("resolves Windows file roots case-insensitively in resolveFileTarget", () => {
    const resolved = resolveFileTarget({
      path: "d:\\AGENT-TEAM\\src\\index.ts",
      hostId: "win",
      wsId: "winWs",
      roots: [{ label: "agent-team", path: "D:\\agent-team", hostId: "win", wsId: "winWs" }],
    });
    expect(resolved.ws).toBe("winWs");
    expect(resolved.path).toBe("src/index.ts");
    expect(resolved.canUpload).toBe(true);
  });
});

describe("resolveCrossDeviceFileOwner", () => {
  const mkWs = (id: string, over: Partial<WorkspaceLike> = {}): WorkspaceLike => ({
    id,
    hostId: "win",
    cwd: "D:/agent-team",
    ...over,
  });
  const mkProject = (id: string, over: Partial<ProjectLike> = {}): ProjectLike => ({
    id,
    hostId: "win",
    root: "D:/agent-team",
    leadWorkspaceId: null,
    ...over,
  });
  const onlineHosts: HostLike[] = [
    { id: "win", connected: true },
    { id: "win2", connected: true },
    { id: "linux", connected: true },
  ];

  it("keeps the current online directory workspace when it contains the absolute path", () => {
    const workspaces = [
      mkWs("winLead", { cwd: "D:/agent-team", projectLink: { projectId: "p1", role: "lead" } }),
      mkWs("winWt", {
        cwd: "D:/agent-team/.worktrees/fix",
        projectLink: { projectId: "p1", role: "worker" },
      }),
    ];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "D:/agent-team/.worktrees/fix/src/a.ts",
        sourceWsId: "winLead",
        workspaces,
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winLead" });
  });

  it("routes cross-device absolute paths to the matching online workspace and deepest worktree", () => {
    const workspaces = [
      mkWs("linuxWs", { hostId: "linux", cwd: "/home/dev/app" }),
      mkWs("winLead", { cwd: "D:/agent-team", projectLink: { projectId: "p1", role: "lead" } }),
      mkWs("winWt", {
        cwd: "D:/agent-team/.worktrees/fix",
        projectLink: { projectId: "p1", role: "worker" },
      }),
    ];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "D:\\agent-team\\.worktrees\\fix\\server\\foo.ts",
        sourceWsId: "linuxWs",
        workspaces,
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winWt" });
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "/home/dev/app/index.ts",
        sourceWsId: "winLead",
        workspaces,
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "linuxWs" });
  });

  it("ranks online, non-archived, same project, same host, and deepest cwd", () => {
    const workspaces = [
      mkWs("offlineDeep", {
        hostId: "winOffline",
        cwd: "D:/agent-team/.worktrees/fix",
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("archivedSame", {
        hostId: "win",
        cwd: "D:/agent-team",
        archivedAt: 1,
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("otherProject", {
        hostId: "win2",
        cwd: "D:/agent-team",
        projectLink: { projectId: "p2", role: "lead" },
      }),
      mkWs("otherHostSameProject", {
        hostId: "win2",
        cwd: "D:/agent-team",
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("sameHostSameProject", {
        hostId: "win",
        cwd: "D:/agent-team",
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("sourceTask", {
        hostId: "win",
        cwd: "",
        task: true,
        projectLink: { projectId: "p1", role: "lead" },
      }),
    ];
    const hosts: HostLike[] = [...onlineHosts, { id: "winOffline", connected: false }];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "D:/agent-team/.worktrees/fix/a.ts",
        sourceWsId: "sourceTask",
        workspaces,
        projects: [],
        hosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "sameHostSameProject" });
  });

  it("treats unlisted hosts as available when hosts list is empty", () => {
    const workspaces = [mkWs("winWs", { hostId: "local", cwd: "D:/agent-team" })];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "D:/agent-team/README.md",
        sourceWsId: "missing",
        workspaces,
        projects: [],
        hosts: [],
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winWs" });
  });

  it("falls back to a matching project root's OS-compatible workspace", () => {
    const workspaces = [
      mkWs("taskLead", {
        hostId: "linux",
        cwd: "",
        task: true,
        projectLink: { projectId: "p1", role: "lead" },
      }),
      mkWs("linuxWorker", {
        hostId: "linux",
        cwd: "/home/dev/other",
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("winWorker", {
        hostId: "win",
        cwd: "D:/different",
        projectLink: { projectId: "p1", role: "worker" },
      }),
    ];
    const projects = [mkProject("p1", { root: "D:/agent-team", leadWorkspaceId: "taskLead" })];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "D:/agent-team/server/foo.ts",
        sourceWsId: "taskLead",
        workspaces,
        projects,
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winWorker" });
  });

  it("opens an out-of-tree file on an online device before falling back to an offline source", () => {
    const workspaces = [
      mkWs("offline", { hostId: "winOffline", cwd: "D:/agent-team" }),
      mkWs("online", { hostId: "win", cwd: "D:/checkout" }),
    ];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "C:/tmp/report.txt",
        sourceWsId: "offline",
        workspaces,
        projects: [],
        hosts: [...onlineHosts, { id: "winOffline", connected: false }],
      }),
    ).toEqual({ kind: "workspace", workspaceId: "online" });
  });

  it("falls back to same-OS workspaces outside repos, or reports unavailable", () => {
    const workspaces = [
      mkWs("linuxWs", { hostId: "linux", cwd: "/home/dev/app" }),
      mkWs("winWs", { hostId: "win", cwd: "D:/agent-team" }),
    ];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "/tmp/report.md",
        sourceWsId: "linuxWs",
        workspaces,
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "linuxWs" });
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "C:/Users/me/notes.txt",
        sourceWsId: "linuxWs",
        workspaces,
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winWs" });
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "C:/Users/me/notes.txt",
        sourceWsId: "linuxWs",
        workspaces: [workspaces[0]],
        projects: [],
        hosts: onlineHosts,
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "No online directory workspace can open this path.",
    });
  });

  it("resolves relative paths from directory workspace or task project sibling", () => {
    const workspaces = [
      mkWs("winLead", {
        cwd: "D:/agent-team",
        projectLink: { projectId: "p1", role: "lead" },
      }),
      mkWs("taskWorker", {
        hostId: "linux",
        cwd: "",
        task: true,
        projectLink: { projectId: "p1", role: "worker" },
      }),
      mkWs("soloTask", { hostId: "linux", cwd: "", task: true }),
    ];
    const projects = [mkProject("p1", { leadWorkspaceId: "winLead" })];
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "notes/plan.md",
        sourceWsId: "winLead",
        workspaces,
        projects,
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winLead" });
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "notes/plan.md",
        sourceWsId: "taskWorker",
        workspaces,
        projects,
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "workspace", workspaceId: "winLead" });
    expect(
      resolveCrossDeviceFileOwner({
        refPath: "~/notes/plan.md",
        sourceWsId: "soloTask",
        workspaces,
        projects,
        hosts: onlineHosts,
      }),
    ).toEqual({ kind: "unavailable", reason: "The file browser needs a directory workspace." });
  });
});

describe("cross-device and task-workspace file links in App", () => {
  const agent = {
    id: "a",
    name: "Architect",
    avatar: "glyph:diamond",
    color: "#999",
    model: "codex",
    isDefault: true,
  };
  const hosts: HostInfo[] = [
    { id: "win", label: "Windows", type: "remote", connected: true, taskChat: true },
    { id: "linux", label: "Linux", type: "local", connected: true, taskChat: true },
  ];
  const project: Project = {
    id: "p1",
    hostId: "win",
    name: "Agent Team",
    root: "D:/agent-team",
    leadWorkspaceId: "winWs",
    createdAt: 1,
    objectives: [],
  };
  const message = (id: string, content: string, extra: Partial<Message> = {}): Message => ({
    id,
    kind: "agent",
    agentId: "a",
    content,
    timestamp: Date.now(),
    status: "done",
    ...extra,
  });
  const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({
    id,
    name: id,
    project: "Agent Team",
    hostId: "win",
    cwd: "D:/agent-team",
    agents: [agent],
    messages: [],
    messagesLoaded: true,
    createdAt: 1,
    ...extra,
  });

  const requested: Array<{ ws: string | null; path: string | null }> = [];

  beforeEach(() => {
    requested.length = 0;
    localStorage.clear();
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const parsed = new URL(String(url), "http://localhost/");
        const targetWs = parsed.searchParams.get("ws");
        const path = parsed.searchParams.get("path");
        if (parsed.pathname === "/api/file") requested.push({ ws: targetWs, path });
        return Promise.resolve(
          Response.json(
            parsed.pathname === "/api/diff"
              ? { files: [] }
              : {
                  kind: "text",
                  path: path ?? "",
                  content: "line1\nline2\n",
                  size: 12,
                  truncated: false,
                },
          ),
        );
      }),
    );
    mockOutbox();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function boot(entries: Workspace[], hash: string, allHosts = hosts) {
    history.replaceState(null, "", hash);
    render(<App />);
    const socket = FakeSocket.instances.at(-1)!;
    act(() => socket.open());
    act(() =>
      socket.receive({
        type: "init",
        workspaces: entries,
        projects: [project],
        hosts: allHosts,
        config: { presets: [], models: [], commands: [] },
      }),
    );
  }

  it("opens a Windows file:// link from a standalone task workspace without auto-closing", async () => {
    boot(
      [
        ws("winWs"),
        ws("soloTask", {
          hostId: "linux",
          cwd: "",
          project: "",
          task: true,
          messages: [message("m1", "See [foo.ts](file:///D:/agent-team/server/foo.ts#L1-L2).")],
        }),
      ],
      "#/workspace/soloTask",
    );
    fireEvent.click(screen.getByText("foo.ts"));
    expect(await screen.findByRole("tab", { name: "foo.ts", selected: true })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "foo.ts" })).toBeTruthy();
    await waitFor(() =>
      expect(requested).toContainEqual({ ws: "winWs", path: "D:/agent-team/server/foo.ts" }),
    );
  });

  it("routes Windows file:// links with encoded spaces and plus signs from a Linux workspace", async () => {
    boot(
      [
        ws("winWs"),
        ws("linuxWs", {
          hostId: "linux",
          cwd: "/home/dev/app",
          messages: [
            message(
              "m1",
              "Check [`foo.ts`](file:///D:/agent-team/server/foo.ts#L1-L2) and [plus](file:///D:/agent-team/a%20b/c+d.ts).",
            ),
            message("m2", "From Windows: `src/origin.ts`.", {
              from: { workspaceId: "winWs", name: "winWs", role: "peer" },
            }),
          ],
        }),
      ],
      "#/workspace/linuxWs",
    );
    fireEvent.click(screen.getByText("foo.ts"));
    await waitFor(() =>
      expect(requested).toContainEqual({ ws: "winWs", path: "D:/agent-team/server/foo.ts" }),
    );
    fireEvent.click(screen.getByText("plus"));
    await waitFor(() =>
      expect(requested).toContainEqual({ ws: "winWs", path: "D:/agent-team/a b/c+d.ts" }),
    );
    fireEvent.click(screen.getByText("src/origin.ts"));
    await waitFor(() => expect(requested).toContainEqual({ ws: "winWs", path: "src/origin.ts" }));
  });

  it("resolves project notes from a task worker and blocks standalone relative refs", async () => {
    boot(
      [
        ws("winWs", { projectLink: { projectId: "p1", role: "lead" } }),
        ws("taskWorker", {
          hostId: "linux",
          cwd: "",
          task: true,
          projectLink: { projectId: "p1", role: "worker" },
          messages: [message("m1", "Read `notes/plan.md`.")],
        }),
        ws("soloTask", {
          hostId: "linux",
          cwd: "",
          project: "",
          task: true,
          messages: [message("m2", "Read `notes/plan.md`.")],
        }),
      ],
      "#/workspace/taskWorker",
    );
    fireEvent.click(screen.getByText("notes/plan.md"));
    await waitFor(() => expect(requested).toContainEqual({ ws: "winWs", path: "notes/plan.md" }));

    fireEvent.click(screen.getByLabelText("Switch project", { selector: "button" }));
    const index = within(screen.getByRole("region", { name: "Project index" }));
    fireEvent.click(index.getByRole("button", { name: "Temporary chats" }));
    expect(screen.getByRole("tab", { name: "soloTask", selected: true })).toBeTruthy();
    fireEvent.click(screen.getByText("notes/plan.md"));
    expect(await screen.findByText("The file browser needs a directory workspace.")).toBeTruthy();
  });

  it("keeps deep-linked cross-device files open in a task workspace and notifies when OS has no workspace", async () => {
    boot(
      [
        ws("winWs"),
        ws("taskWs", {
          hostId: "linux",
          cwd: "",
          project: "",
          task: true,
          messages: [message("m1", "Check [other](file:///home/only/linux.ts).")],
        }),
      ],
      "#/workspace/taskWs/files/D%3A/agent-team/server/foo.ts?owner=winWs",
    );
    expect(await screen.findByRole("tab", { name: "foo.ts", selected: true })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "foo.ts" })).toBeTruthy();
    await waitFor(() =>
      expect(requested).toContainEqual({ ws: "winWs", path: "D:/agent-team/server/foo.ts" }),
    );
    fireEvent.click(screen.getByText("other"));
    expect(
      (await screen.findAllByText("No online directory workspace can open this path.")).length,
    ).toBeGreaterThan(0);
    expect(requested.some((r) => r.path === "/home/only/linux.ts")).toBe(false);
  });

  it("auto-closes a task workspace file route without a valid directory owner", async () => {
    boot(
      [ws("soloTask", { hostId: "linux", cwd: "", project: "", task: true })],
      "#/workspace/soloTask/files/notes/plan.md",
    );
    await waitFor(() => expect(location.hash).toBe("#/workspace/soloTask"));
  });
});
