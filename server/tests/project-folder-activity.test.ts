import { expect, it } from "vitest";
import { setupProjects } from "./projectHarness";

it("warns the leader about an active sibling without blocking or modifying the new task", async () => {
  const { create, call, session, workers } = setupProjects();
  const { lead } = create("Book");
  const start = (title: string) =>
    call(lead, "start_session", { title, cwd: "wt", task: "Review" });
  expect(await start("Builder")).not.toContain("Concurrent edits");
  const [first] = workers();
  expect(session(first).isRunning).toBe(true);
  const reply = await start("Reviewer");
  expect(reply).toContain("Started session " + workers()[1].id);
  expect(reply).toContain("Concurrent edits");
  expect(reply).toContain(first.id);
  const message = workers()[1].messages.find((m) => m.kind === "user");
  expect(message?.content).toBe("Review");
  expect(message?.queuedPrompt ?? session(workers()[1]).sent[0]).toBe(
    "[From the project lead]\n\nReview",
  );
});

it.each(["different host", "different project", "idle", "archived", "other directory"])(
  "omits unrelated activity when checking a folder (%s)",
  async (kind) => {
    const { create, call, endTurn, workers, root } = setupProjects();
    const { lead } = create("Book");
    const start = () => call(lead, "start_session", { title: "Worker", cwd: "wt", task: "Review" });
    await start();
    const [first] = workers();
    if (kind === "different host") first.hostId = "linux";
    if (kind === "different project") first.projectLink = { projectId: "private", role: "worker" };
    if (kind === "idle") {
      endTurn(first);
      expect(first.isIdle).toBe(true);
    }
    if (kind === "archived") first.archivedAt = Date.now();
    if (kind === "other directory") first.cwd = root;
    const reply = await start();
    expect(reply).not.toContain("Concurrent edits");
    expect(reply).not.toContain(first.id);
  },
);
