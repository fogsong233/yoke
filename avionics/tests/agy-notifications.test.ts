import { expect, it } from "vitest";
import { endedText, finishedText, taskNotifications } from "../src/drivers/agy/tasks";
import type { PendingTaskNote, TaskEnd } from "../src/drivers/shared/session-state";

function note(id: string, changes: Partial<TaskEnd> = {}): PendingTaskNote {
  return {
    id,
    command: "npm test",
    end: {
      exitCode: 0,
      signal: null,
      stopped: false,
      durationMs: 2500,
      log: `logs/${id}.log`,
      output: "x".repeat(8192),
      ...changes,
    },
  };
}

it("bounds automatic success previews without changing explicit output or foreground results", () => {
  const task = note("test");
  const { id, command, end } = task;
  const original = end.output;
  const preview = `…${original.slice(-509)}`;
  expect(taskNotifications([task])).toBe(endedText(id, command, { ...end, output: preview }));
  expect(Buffer.byteLength(preview)).toBe(512);
  expect(endedText(id, command, end)).toContain(original);
  expect(finishedText(end)).toContain(original);
});

it("keeps full UTF-8 characters when the preview would start inside an emoji", () => {
  const suffix = `${"界".repeat(168)}✅!`;
  const task = note("unicode", { output: `${"🧪".repeat(300)}${suffix}` });
  expect(taskNotifications([task])).toBe(
    endedText(task.id, task.command, { ...task.end, output: `…${suffix}` }),
  );
});

it("preserves diagnostic tails, restored output without logs, and short successes in order", () => {
  const notes = [
    note("failure", { exitCode: 1 }),
    note("signal", { exitCode: null, signal: "SIGTERM" }),
    note("spawn", { exitCode: null }),
    note("stopped", { stopped: true }),
    note("restored", { log: "" }),
    note("exact", { output: "x".repeat(512) }),
    note("empty", { output: "" }),
  ];
  expect(taskNotifications(notes)).toBe(
    notes.map(({ id, command, end }) => endedText(id, command, end)).join("\n\n"),
  );
  expect(taskNotifications([])).toBe("");
});
