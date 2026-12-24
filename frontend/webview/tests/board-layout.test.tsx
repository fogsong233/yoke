import { describe, it, expect } from "vitest";
import { layout, reach, relations, stage, matches } from "../src/project/board";
import type { Objective } from "../src/state/useServer";

const o = (id: string, over: Partial<Objective> = {}): Objective => ({
  id,
  area: id.split("/")[0],
  title: id,
  goal: `goal of ${id}`,
  status: "active",
  priority: "normal",
  dependsOn: [],
  tasks: [],
  decisions: [],
  sessions: [],
  updatedAt: 1_800_000_000_000,
  ...over,
});

// A slice of a real board: prerequisites across areas, work in progress,
// things put off and dropped, open and settled decisions.
const objectives: Objective[] = [
  o("foundation/identity", {
    title: "Declaration identity",
    priority: "high",
    tasks: [
      { id: "t1", text: "entity hash", state: "done" },
      { id: "t2", text: "content closure", state: "doing", session: "w1" },
      { id: "t3", text: "old USR path", state: "dropped" },
    ],
    decisions: [{ id: "d1", question: "hash width?", outcome: "64 bits" }],
    sessions: ["w1"],
    context: "Half of the **index** uses it.",
  }),
  o("index/name-ranges", {
    title: "Multi-token name ranges",
    dependsOn: ["foundation/identity"],
    decisions: [{ id: "d1", question: "store ranges or recompute?" }],
  }),
  o("cli/refactor", {
    title: "Rename across the project",
    dependsOn: ["index/name-ranges", "foundation/identity", "cli/edits"],
  }),
  o("infra/lto", {
    title: "LTO build",
    status: "later",
    priority: "low",
    reason: "after the toolchain bump",
  }),
  o("infra/codec", { title: "Drop codec", status: "dropped", reason: "not worth it" }),
  o("foundation/paths", { title: "Canonical paths", status: "done" }),
];

describe("board relations", () => {
  it("know what blocks what, where each stands and how deep it sits", () => {
    const rel = relations(objectives);
    expect(rel.get("cli/refactor")).toEqual({
      blockedBy: ["index/name-ranges", "foundation/identity"],
      unblocks: [],
      dropped: [],
      missing: ["cli/edits"],
    });
    expect(rel.get("foundation/identity")!.unblocks).toEqual(["index/name-ranges", "cli/refactor"]);
    expect(stage(objectives[0], rel.get("foundation/identity")!)).toBe("in progress");
    expect(stage(objectives[1], rel.get("index/name-ranges")!)).toBe("blocked");
    expect(stage(objectives[3], rel.get("infra/lto")!)).toBeNull();
    expect(layout(objectives.slice(0, 3)).columns.map((c) => c.map((x) => x.id))).toEqual([
      ["foundation/identity"],
      ["index/name-ranges"],
      ["cli/refactor"],
    ]);
    expect([...reach(objectives, "cli/refactor", "up")].sort()).toEqual([
      "foundation/identity",
      "index/name-ranges",
    ]);
    expect([...reach(objectives, "foundation/identity", "down")].sort()).toEqual([
      "cli/refactor",
      "index/name-ranges",
    ]);
    expect(
      matches(objectives[0], {
        area: null,
        statuses: ["active"],
        search: "closure",
        archive: false,
      }),
    ).toBe(true);
  });

  it("lay out a hand-made cycle without hanging", () => {
    const loop = [o("a/x", { dependsOn: ["a/y"] }), o("a/y", { dependsOn: ["a/x"] })];
    expect(layout(loop).columns.flat()).toHaveLength(2);
  });
});
