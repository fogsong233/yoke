import { expect, it } from "vitest";
import { workspaceConversation } from "../src/core/conversation";
import { parseRoute, routeHash } from "../src/core/navigation";
import type { Workspace } from "../src/state/useServer";

const legacy: Workspace = {
  id: "legacy/a#1",
  name: "历史",
  project: "book",
  hostId: "desk",
  cwd: "D:\\资料",
  createdAt: 10,
  agents: ["one", "two"].map((id) => ({
    id,
    name: id,
    model: "test",
    avatar: id,
    color: "red",
    isDefault: id === "one",
  })),
  messages: [
    {
      id: "read",
      kind: "user",
      agentId: null,
      timestamp: 11,
      status: "done",
      content: "page",
      images: [{ name: "some.png", url: "/uploads/some.png" }],
    },
    {
      id: "later",
      kind: "user",
      agentId: null,
      timestamp: 12,
      status: "queued",
      content: "next",
      queuedFor: "two",
    },
  ],
};

it("keeps the legacy center record separate from the device that runs its members", () => {
  const before = structuredClone(legacy);
  const view = workspaceConversation(legacy);
  expect(view.record).toEqual({ kind: "center" });
  expect(view.projectLink).toBeUndefined();
  expect(view.role).toBe("task");
  expect(view.messages).toBe(legacy.messages);
  expect(view.members.map(({ agent, execution }) => [agent.id, execution])).toEqual([
    ["one", { hostId: "desk", cwd: "D:\\资料" }],
    ["two", { hostId: "desk", cwd: "D:\\资料" }],
  ]);
  expect(view.members[1].agent).toBe(legacy.agents[1]);
  expect(legacy).toEqual(before);
  expect(routeHash({ workspace: view.id, message: view.messages[0].id })).toBe(
    "#/workspace/legacy%2Fa%231/message/read",
  );
});

it("preserves a portable project's archived worker, including reporting and paged history", () => {
  const saved: Workspace = {
    ...legacy,
    portable: true,
    archivedAt: 25,
    messagesLoaded: false,
    messages: [],
    projectLink: { role: "worker", projectId: "p/old", unreported: true, isolated: true },
  };
  const snapshot = structuredClone(saved);
  const view = workspaceConversation(saved);
  expect(view).toMatchObject({
    id: saved.id,
    name: saved.name,
    record: { kind: "node", hostId: "desk" },
    archivedAt: 25,
    projectLink: snapshot.projectLink,
    role: "worker",
    messages: [],
  });
  expect(parseRoute("#/project/p%2Fold/board")).toEqual({ board: view.projectLink?.projectId });
  expect(
    workspaceConversation({ ...saved, messagesLoaded: true, messages: legacy.messages }).messages,
  ).toBe(legacy.messages);
  expect(saved).toEqual(snapshot);
});

it("projects a role change onto the original task and keeps its peers, messages and device", () => {
  const before = workspaceConversation(legacy);
  const leader = workspaceConversation({
    ...legacy,
    projectLink: { role: "lead", projectId: "course" },
  });
  expect(leader.role).toBe("leader");
  expect(leader.id).toBe(before.id);
  expect(leader.messages).toBe(before.messages);
  expect(leader.members).toEqual(before.members);
  expect(leader.record).toEqual(before.record);
  expect(leader.execution).toEqual(before.execution);
  expect(legacy.projectLink).toBeUndefined();
});

it("keeps an empty session's folder and identity even when another device has the same path", () => {
  const first = workspaceConversation({ ...legacy, agents: [] });
  const second = workspaceConversation({ ...legacy, id: "other", hostId: "laptop", agents: [] });
  expect(first.members).toEqual([]);
  expect(first.execution.cwd).toBe(second.execution.cwd);
  expect(first.execution.hostId).not.toBe(second.execution.hostId);
  expect(first.id).not.toBe(second.id);
  expect(parseRoute("#/workspace/legacy%2Fa%231/files/docs/manual.pdf?owner=other&line=3")).toEqual(
    {
      workspace: first.id,
      panel: "files",
      file: { owner: second.id, path: "docs/manual.pdf", line: 3 },
    },
  );
});
