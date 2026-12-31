import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setColorMode, startColorMode } from "../src/ui/colorMode";
import { useCanvas } from "../src/layout/useCanvas";
import {
  groups,
  visibleGroups,
  move,
  initialLayout,
  insertBetween,
  open,
  close,
  resize,
} from "../src/layout/model";
import { workbench } from "../src/layout/workbench";
import { arrange } from "../src/layout/geometry";
import type { PanelName } from "../src/layout/content";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

it("migrates saved color modes and writes the neutral preference", () => {
  localStorage.setItem("agent-team.appearance", JSON.stringify({ theme: "bloom", night: false }));
  const stop = startColorMode();
  expect(document.documentElement.dataset.theme).toBe("light");
  setColorMode("dark");
  expect(JSON.parse(localStorage.getItem("agent-team.appearance")!)).toEqual({ theme: "dark" });
  expect(document.documentElement.dataset.theme).toBe("dark");
  stop();
});

const chat = { kind: "chat", owner: "a" } as const;
const panel = (panel: PanelName) => ({ kind: "panel", panel }) as const;
const original = () => workbench(initialLayout(chat));
const size = { width: 1480, height: 890 };

it("treats Projects, Files, Git Changes and Sessions as independently movable tabs", () => {
  const first = original();
  const [projects, files, agent, sessions] = groups(first.root);
  expect(files.tabs).toMatchObject([panel("files"), panel("changes")]);
  const split = move(first, panel("changes"), { group: agent.id, edge: "right" });
  expect(visibleGroups(split.root)).toHaveLength(5);
  const merged = move(split, panel("sessions"), { group: projects.id });
  expect(groups(merged.root).find((g) => g.id === projects.id)?.tabs).toMatchObject([
    panel("projects"),
    panel("devices"),
    panel("sessions"),
  ]);
  expect(groups(merged.root).find((g) => g.id === sessions.id)?.tabs).toMatchObject([
    panel("usage"),
  ]);
  expect(arrange(merged, size, true).panes).toHaveLength(1);
  expect(arrange(merged, size, false).panes).toHaveLength(5);
});

it("keeps a closed panel's split and size when it is reopened after a project change and reload", () => {
  const mount = () =>
    renderHook((id: string) => useCanvas(id, { ...chat, owner: id }, true), {
      initialProps: "one",
    });
  const { result, rerender, unmount } = mount();
  const { split, length } = arrange(result.current.layout, size, false).dividers.find(
    (d) => d.split.fixed === 222,
  )!;
  act(() => result.current.commit(resize(result.current.layout, split, 301 / length, length)));
  const projects = result.current.panes[0];
  for (const tab of projects.tabs) act(() => result.current.close("tab", tab.id));
  rerender("two");
  expect(result.current.selection).toMatchObject({ owner: "two" });
  expect(visibleGroups(result.current.layout.root)).toHaveLength(3);
  unmount();
  const restored = mount();
  expect(visibleGroups(restored.result.current.layout.root)).toHaveLength(3);
  act(() => restored.result.current.open(panel("projects")));
  const layout = restored.result.current.layout;
  expect(arrange(layout, size, false).panes[0].box.width).toBe(301);
  expect(groups(layout.root)[0].tabs).toMatchObject([
    panel("projects"),
    { ...panel("devices"), hidden: true },
  ]);
  expect(restored.result.current.tabs.filter((t) => t.kind === "chat")).toMatchObject([
    { owner: "one" },
  ]);
});

it("preserves a divider placement after visiting a project that lacks the document column", () => {
  const { result, rerender } = renderHook(
    (id: string) => useCanvas(id, { ...chat, owner: id }, true),
    { initialProps: "a" },
  );
  act(() => result.current.open({ kind: "file", owner: "a", ref: { path: "src.ts" } }));
  const divider = arrange(result.current.layout, size, false).dividers.find(
    (d) => !d.split.fixed,
  )!.split;
  act(() => result.current.commit(insertBetween(result.current.layout, panel("changes"), divider)));
  const order = () => result.current.tabs.map((t) => (t.kind === "panel" ? t.panel : t.kind));
  expect(order()).toEqual([
    "projects",
    "devices",
    "files",
    "file",
    "changes",
    "chat",
    "sessions",
    "usage",
  ]);
  rerender("b");
  expect(order()).not.toContain("file");
  rerender("a");
  expect(order()).toEqual([
    "projects",
    "devices",
    "files",
    "file",
    "changes",
    "chat",
    "sessions",
    "usage",
  ]);
});

it("leaves an empty work area when the last document is closed with navigation hidden", () => {
  let current = open(original(), { kind: "file", owner: "a", ref: { path: "src.ts" } });
  const tabs = groups(current.root).flatMap((p) => p.tabs);
  for (const tab of [
    ...tabs.filter((t) => t.kind !== "file"),
    ...tabs.filter((t) => t.kind === "file"),
  ])
    current = close(current, "tab", tab.id).layout;
  expect(visibleGroups(current.root)).toHaveLength(1);
  expect(visibleGroups(current.root)[0].tabs).toEqual([]);
});

it("inserts a full column at a divider, preserves the file split and reopens a single chat", () => {
  const first = original();
  if (first.root.kind !== "split") throw Error();
  const next = insertBetween(first, panel("changes"), first.root);
  const frame = arrange(next, size, false);
  expect(frame.panes[2].pane.tabs).toMatchObject([panel("changes")]);
  expect(frame.panes[2].box.height).toBe(size.height);
  const id = groups(next.root).find((p) => p.tabs.some((t) => t.kind === "chat"))!.active!;
  const hidden = close(next, "tab", id).layout;
  const restored = open(hidden, { kind: "chat", owner: "b" });
  expect(
    groups(restored.root).flatMap((p) => p.tabs.filter((t) => t.kind === "chat")),
  ).toMatchObject([{ id, owner: "b" }]);
});
