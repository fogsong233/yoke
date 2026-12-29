import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GitInfo } from "agent-team-wire/protocol/git";
import {
  WorkspaceCwdTracker,
  extractWorkingDirectoryHint,
  isIgnoredHintPath,
  matchLongestRoot,
} from "../core/workspace/cwd-tracker";
import type { Workspace } from "../core/workspace/workspace";
import { setupProjects } from "./projectHarness";

describe("extractWorkingDirectoryHint", () => {
  it("extracts edited file paths from Claude Edit/Write toolInput and ignores Read/Grep", () => {
    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Edit",
          content: "**Edit** `C:/Users/Erno/worktrees/agent-team-web-ui/src/a.tsx`",
          toolInput: {
            tool: "Edit",
            file_path: "C:/Users/Erno/worktrees/agent-team-web-ui/src/a.tsx",
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "C:\\Users\\Erno\\worktrees\\agent-team-web-ui\\src\\a.tsx",
      kind: "file",
    });

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Read",
          content: "**Read** `C:/Users/Erno/worktrees/agent-team-web-ui/src/a.tsx`",
        },
        "D:\\agent-team",
      ),
    ).toBeNull();
  });

  it("extracts paths from multi-file Edit toolInput and skips ignored paths first", () => {
    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Edit",
          content: "**Edit**",
          toolInput: {
            tool: "Edit",
            file_path: "D:\\agent-team\\.agent-team\\notes\\x.md",
            file_paths: [
              "D:\\agent-team\\.agent-team\\notes\\x.md",
              "D:\\agent-team-unified\\src\\app.ts",
            ],
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "D:\\agent-team-unified\\src\\app.ts",
      kind: "file",
    });

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Write",
          content: "**Write**",
          toolInput: {
            tool: "Write",
            file_path: "C:/Users/Erno/worktrees/agent-team-drawer/Drawer.kt",
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "C:\\Users\\Erno\\worktrees\\agent-team-drawer\\Drawer.kt",
      kind: "file",
    });
  });

  it("does not scrape unstructured markdown text when toolInput is absent", () => {
    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "edit_file",
          content:
            '**edit_file**\n```json\n{\n  "Path": "C:\\\\Users\\\\Erno\\\\worktrees\\\\agent-team-drawer\\\\Drawer.kt"\n}\n```',
        },
        "D:\\agent-team",
      ),
    ).toBeNull();

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "apply_patch",
          content: "*** Begin Patch\n*** Update File: /repo-wt/src/app.ts\n@@\n",
        },
        "/repo",
      ),
    ).toBeNull();

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Edit",
          content: "**Edit**\n```\n+ D:\\agent-team-unified\\src\\app.ts\n```",
        },
        "D:\\agent-team",
      ),
    ).toBeNull();

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**\n```bash\ncd /d/agent-team-unified && npm test\n```",
        },
        "D:\\agent-team",
      ),
    ).toBeNull();
  });

  it("extracts cd / pushd / Set-Location directory targets while ignoring bare or variable paths", () => {
    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**",
          toolInput: {
            tool: "Bash",
            command: "cd /d/agent-team-unified && npm test",
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "D:\\agent-team-unified",
      kind: "dir",
    });

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**",
          toolInput: {
            tool: "Bash",
            command: "Set-Location -Path C:\\Users\\Erno\\worktrees\\agent-team-drawer; git status",
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "C:\\Users\\Erno\\worktrees\\agent-team-drawer",
      kind: "dir",
    });

    for (const cmd of ["cd ~", "cd -", "cd $TARGET", "cd"]) {
      expect(
        extractWorkingDirectoryHint(
          {
            kind: "tool_use",
            toolName: "Bash",
            content: "**Bash**",
            toolInput: { tool: "Bash", command: cmd },
          },
          "D:\\agent-team",
        ),
        cmd,
      ).toBeNull();
    }
  });

  it("extracts git worktree add and git -C write commands, but ignores read-only git -C status", () => {
    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**",
          toolInput: {
            tool: "Bash",
            command:
              "git -C /d/agent-team worktree add -b ui/foo C:/Users/Erno/worktrees/agent-team-foo main",
          },
        },
        "D:\\agent-team",
      ),
    ).toEqual({
      path: "C:\\Users\\Erno\\worktrees\\agent-team-foo",
      kind: "dir",
    });

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**",
          toolInput: {
            tool: "Bash",
            command: "git -C /worktrees/wt-1 switch -c feat/bar",
          },
        },
        "/repo",
      ),
    ).toEqual({
      path: "/worktrees/wt-1",
      kind: "dir",
    });

    expect(
      extractWorkingDirectoryHint(
        {
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**",
          toolInput: {
            tool: "Bash",
            command: "git -C /worktrees/wt-1 status -sb",
          },
        },
        "/repo",
      ),
    ).toBeNull();
  });

  it("ignores scratch, temp, appData, .gemini and .agent-team paths", () => {
    for (const p of [
      "C:\\Users\\Erno\\.gemini\\antigravity-cli\\brain\\abc\\scratch\\test.sh",
      "D:\\agent-team\\.agent-team\\projects\\p1\\notes\\plan.md",
      "C:\\Users\\Erno\\AppData\\Local\\Temp\\foo.txt",
      "/tmp/scratch.ts",
    ]) {
      expect(isIgnoredHintPath(p), p).toBe(true);
    }
  });
});

describe("WorkspaceCwdTracker", () => {
  it("automatically moves a worker cwd to the active git worktree root without touching leads or isolated workers", async () => {
    const applied: Array<{ id: string; cwd: string }> = [];
    const makeWs = (
      id: string,
      role: "lead" | "worker",
      cwd: string,
      isolated = false,
    ): Workspace =>
      ({
        id,
        cwd,
        isArchived: false,
        projectLink: { projectId: "p1", role, ...(isolated && { isolated: true }) },
      }) as unknown as Workspace;

    const worker = makeWs("w1", "worker", "D:\\agent-team");
    const standalone = {
      id: "plain",
      cwd: "D:\\agent-team",
      isArchived: false,
    } as unknown as Workspace;
    const lead = makeWs("lead", "lead", "D:\\agent-team");
    const isolated = makeWs("iso", "worker", "D:\\agent-team", true);
    const map = new Map([
      [worker.id, worker],
      [standalone.id, standalone],
      [lead.id, lead],
      [isolated.id, isolated],
    ]);

    const tracker = new WorkspaceCwdTracker({
      workspace: (id) => map.get(id),
      projectRoot: () => "D:\\agent-team",
      resolveDir: (_w, dir) => Promise.resolve({ cwd: dir, root: "D:\\agent-team" }),
      listTrees: () =>
        Promise.resolve(["D:\\agent-team", "C:\\Users\\Erno\\worktrees\\agent-team-web-ui"]),
      gitStatus: (_w, cwd): Promise<GitInfo | null> =>
        Promise.resolve({
          branch: cwd.includes("web-ui") ? "ui/web-readability" : "main",
          dirty: 1,
          ahead: 0,
          behind: 0,
        }),
      applyCwd: (w, cwd) => {
        w.cwd = cwd;
        applied.push({ id: w.id, cwd });
      },
    });

    const editEvent = {
      kind: "tool_use" as const,
      toolName: "Edit",
      content: "**Edit** `C:/Users/Erno/worktrees/agent-team-web-ui/frontend/webview/src/App.tsx`",
      toolInput: {
        tool: "Edit",
        file_path: "C:/Users/Erno/worktrees/agent-team-web-ui/frontend/webview/src/App.tsx",
      },
    };

    tracker.observe(lead, editEvent);
    tracker.observe(isolated, editEvent);
    tracker.observe(worker, editEvent);
    tracker.observe(standalone, editEvent);

    await vi.waitFor(() => expect(applied).toHaveLength(2));
    expect(applied).toEqual([
      { id: "w1", cwd: "C:\\Users\\Erno\\worktrees\\agent-team-web-ui" },
      { id: "plain", cwd: "C:\\Users\\Erno\\worktrees\\agent-team-web-ui" },
    ]);

    const listed = await tracker.listWorktrees(worker);
    expect(listed.cwd).toBe("C:\\Users\\Erno\\worktrees\\agent-team-web-ui");
    expect(listed.worktrees).toEqual([
      {
        path: "D:\\agent-team",
        branch: "main",
        dirty: 1,
        ahead: 0,
        behind: 0,
        current: false,
      },
      {
        path: "C:\\Users\\Erno\\worktrees\\agent-team-web-ui",
        branch: "ui/web-readability",
        dirty: 1,
        ahead: 0,
        behind: 0,
        current: true,
      },
    ]);
  });

  it("matches longest worktree root cleanly", () => {
    expect(matchLongestRoot(["/repo", "/repo/sub-wt"], "/repo/sub-wt/src/index.ts")).toBe(
      "/repo/sub-wt",
    );
  });
});

describe("set_working_dir tool and dynamic workspace cwd", () => {
  it("switches a worker cwd without replacing its live session and refuses isolated workers", async () => {
    const { host, root, create, session, call, manager } = setupProjects();
    const { project } = create("dynamic-cwd");
    const wtA = join(root, "wt");
    const wtB = join(root, "wt-b");
    mkdirSync(wtB, { recursive: true });

    const worker = host.createWorkspace("Worker", wtA, {
      projectId: project.id,
      role: "worker",
    });
    host.addAgent(worker, "Worker", "claude-opus-5-5", "", "");
    const isolated = host.createWorkspace("Isolated", wtA, {
      projectId: project.id,
      role: "worker",
      isolated: true,
    });
    host.addAgent(isolated, "Isolated", "claude-opus-5-5", "", "");

    const beforeSession = session(worker);
    const refreshed: string[] = [];
    host.workspaceGitRefresh = (w) => refreshed.push(w.cwd);

    expect(
      session(isolated).panelTools!.tools.find((t) => t.name === "set_working_dir"),
    ).toBeUndefined();
    const reply = await call(worker, "set_working_dir", { path: wtB });
    expect(reply).toContain(wtB);
    expect(worker.cwd).toBe(wtB);
    expect(session(worker)).toBe(beforeSession);
    expect(refreshed).toEqual([wtB]);

    // Manual UI switch via manager.setWorkingDir works for non-isolated and isolated workers too.
    await manager.setWorkingDir(worker.id, wtA, false);
    expect(worker.cwd).toBe(wtA);
  });
});
