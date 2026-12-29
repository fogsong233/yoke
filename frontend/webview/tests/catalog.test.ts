import { describe, it, expect } from "vitest";
import { catalog, sections } from "../src/core/catalog";
import { Workspace } from "../src/state/useServer";

const NOW = 1_800_000_000_000;

function ws(id: string, cwd: string, lastMessageAt: number, busy = false): Workspace {
  return {
    id,
    name: id,
    project: cwd.split("/").pop() ?? "",
    hostId: "local",
    cwd,
    git: null,
    pr: null,
    agents: busy
      ? [{ id: "a", name: "A", model: "m", avatar: "x", color: "#fff", isDefault: true, busy }]
      : [],
    messages: [],
    createdAt: lastMessageAt - 1000,
    lastMessageAt,
  };
}

describe("catalog", () => {
  it("keeps temporary chats separate from a folder named tasks and pending project links", () => {
    const chat = { ...ws("quick", "", NOW), task: true as const };
    const groups = catalog([
      ws("folder", "tasks", NOW),
      chat,
      { ...chat, id: "pending", projectLink: { projectId: "p", role: "lead" } },
      { ...chat, id: "old", archivedAt: NOW },
    ]);
    expect(groups.filter((g) => g.temporary).map((g) => g.sessions)).toEqual([[chat]]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(3);
  });

  it("groups by cwd and sorts groups and members by recency", () => {
    const groups = catalog([
      ws("old-a", "/repo/a", NOW - 10 * 86_400_000),
      ws("new-b", "/repo/b", NOW - 1000),
      ws("new-a", "/repo/a", NOW - 2000),
    ]);
    // /repo/b's newest activity (NOW-1000) beats /repo/a's (NOW-2000).
    expect(groups.map((g) => g.name)).toEqual(["b", "a"]);
    expect(groups[1].sessions.map((w) => w.id)).toEqual(["new-a", "old-a"]);
    expect(groups[1].name).toBe("a");
    expect(groups[1].lastActive).toBe(NOW - 2000);
  });

  it("marks groups with busy agents as running", () => {
    const groups = catalog([ws("idle", "/repo/a", NOW), ws("busy", "/repo/a", NOW - 500, true)]);
    expect(groups[0].running).toBe(true);
  });
});

describe("running state includes background subagents", () => {
  it("marks a group running when an agent is waiting on background work, not when sleeping", () => {
    const w = ws("bg", "/repo/bg", NOW - 1000);
    w.agents = [
      {
        id: "a",
        name: "A",
        model: "m",
        avatar: "x",
        color: "#fff",
        isDefault: true,
        state: "waiting",
      },
    ];
    const groups = catalog([w]);
    expect(groups[0].running).toBe(true);
    w.agents = [{ ...w.agents[0], state: "sleeping" }];
    expect(catalog([w])[0].running).toBe(false);
  });
});

describe("archived workspaces", () => {
  it("keeps archived workspaces out of the folder groups", () => {
    const live = ws("live", "/repo/a", NOW - 1000);
    const old = { ...ws("old", "/repo/a", NOW - 20 * 86_400_000), archivedAt: NOW - 1000 };
    const groups = catalog([live, old]);
    expect(groups).toHaveLength(1);
    expect(groups[0].sessions.map((w) => w.id)).toEqual(["live"]);
    expect(groups[0].archived).toEqual([old]);
  });

  it("lists archived workspaces newest first in a dedicated archive section", () => {
    const a = { ...ws("a", "/repo/x", NOW - 5000), archivedAt: NOW };
    const b = { ...ws("b", "/repo/y", NOW - 1000), archivedAt: NOW };
    const result = sections(catalog([a, b]), [], [], "");
    expect(result.map((s) => s.title)).toEqual(["Archived"]);
    expect(result[0].groups.flatMap((g) => g.archived.map((w) => w.id))).toEqual(["b", "a"]);
  });
});

describe("a project's archive", () => {
  it("holds its archived sessions, dated by them too; those in no project stay apart", () => {
    const project = {
      id: "p1",
      name: "clice",
      root: "/repo/clice",
      leadWorkspaceId: "lead",
      createdAt: 0,
      objectives: [],
    };
    const lead = {
      ...ws("lead", "/repo/clice", 1000),
      projectLink: { projectId: "p1", role: "lead" as const },
    };
    const old = {
      ...ws("old", "/repo/clice", 5000),
      archivedAt: 6000,
      projectLink: { projectId: "p1", role: "worker" as const },
    };
    const loose = { ...ws("loose", "/repo/other", 3000), archivedAt: 4000 };
    const [g] = catalog([lead, old, loose], [project]);
    expect(g.sessions.map((w) => w.id)).toEqual(["lead"]);
    expect(g.archived.map((w) => w.id)).toEqual(["old"]);
    expect(g.lastActive).toBe(5000);
    expect(
      catalog([lead, old, loose], [project])
        .filter((g) => !g.project)
        .flatMap((g) => g.archived.map((w) => w.id)),
    ).toEqual(["loose"]);
  });
});

it("searches a large index without duplicating pinned and recent entries", () => {
  const groups = catalog(
    Array.from({ length: 130 }, (_, i) => ws(String(i), "/work/" + i, NOW - i)),
  );
  const result = sections(groups, [groups[30].key], [groups[30].key, groups[1].key], "");
  expect(result.map((s) => s.groups.length)).toEqual([1, 1, 128]);
  expect(sections(groups, [], [], "129")[0].groups[0].name).toBe("129");
});
