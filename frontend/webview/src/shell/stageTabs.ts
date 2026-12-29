import { useEffect, useState } from "react";
import { z } from "zod";
import { readSetting, writeSetting } from "../core/settings";
import type { FileRef } from "../chat/fileRef";
import type { ChangedFile, Changes } from "../panels/ChangesView";

export type Trace = {
  id: string;
  title: string;
  command?: string;
  input?: string;
  output: string;
  exitCode?: number;
  durationMs?: number;
  error?: boolean;
};

export type StageContent =
  | { kind: "file"; owner: string; ref: FileRef }
  | {
      kind: "diff";
      owner: string;
      dir: string;
      changes: Pick<Changes, "top" | "against">;
      file: ChangedFile;
    }
  | { kind: "plugin"; owner: string; viewId: string; title: string }
  | { kind: "screen"; hostId: string; surfaceId?: string; title: string }
  | { kind: "board"; projectId: string }
  | { kind: "trace"; trace: Trace }
  | { kind: "tasks" }
  | { kind: "devices" }
  | { kind: "search"; requestId: number };

export type StageTab = StageContent & { id: string; pinned?: boolean };
type Group = { tabs: StageTab[]; active?: string; maximized?: boolean };
export type CloseAction = "tab" | "others" | "left" | "right" | "all";

const empty: Group = { tabs: [] };

export function stageId(tab: StageContent): string {
  switch (tab.kind) {
    case "file":
      return JSON.stringify([tab.kind, tab.owner, tab.ref.path]);
    case "diff":
      return JSON.stringify([tab.kind, tab.owner, tab.dir, tab.file.path]);
    case "plugin":
      return JSON.stringify([tab.kind, tab.owner, tab.viewId]);
    case "board":
      return JSON.stringify([tab.kind, tab.projectId]);
    case "screen":
      return JSON.stringify([tab.kind, tab.hostId, tab.surfaceId]);
    case "trace":
      return JSON.stringify([tab.kind, tab.trace.id]);
    default:
      return tab.kind;
  }
}

function closes(tab: StageTab, i: number, clicked: number, action: CloseAction) {
  if (action === "tab") return i === clicked;
  if (tab.pinned) return false;
  switch (action) {
    case "others":
      return i !== clicked;
    case "left":
      return i < clicked;
    case "right":
      return i > clicked;
    case "all":
      return true;
  }
}

export function closeStageTabs(group: Group, action: CloseAction, id = group.active): Group {
  const clicked = group.tabs.findIndex((tab) => tab.id === id);
  if (clicked < 0 && action !== "all") return group;
  const remaining = group.tabs.filter((tab, i) => !closes(tab, i, clicked, action));
  if (remaining.length === group.tabs.length) return group;
  const kept = new Set(remaining.map((tab) => tab.id));
  const index = group.tabs.findIndex((tab) => tab.id === group.active);
  const neighbor =
    group.tabs.slice(index + 1).find((tab) => kept.has(tab.id)) ??
    group.tabs
      .slice(0, Math.max(index, 0))
      .reverse()
      .find((tab) => kept.has(tab.id));
  return {
    tabs: remaining,
    active: group.active && kept.has(group.active) ? group.active : neighbor?.id,
    maximized: remaining.length > 0 && group.maximized,
  };
}

export function unpinnedTargets(tabs: readonly StageTab[], id: string, action: CloseAction) {
  const clicked = tabs.findIndex((tab) => tab.id === id);
  return tabs.some((tab, i) => closes(tab, i, clicked, action));
}

// Persist references only. Tool output, search results, rendered file contents
// and live screen leases must never be copied to the layout.
const text = z.string().max(4096);
const savedContent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("board"), projectId: text }),
  z.object({ kind: z.literal("screen"), hostId: text, surfaceId: text.optional(), title: text }),
  z.object({ kind: z.literal("plugin"), owner: text, viewId: text, title: text }),
  z.object({ kind: z.literal("devices") }),
  z.object({ kind: z.literal("tasks") }),
  z.object({
    kind: z.literal("file"),
    owner: text,
    ref: z.object({ path: text, line: z.number().optional(), endLine: z.number().optional() }),
  }),
  z.object({
    kind: z.literal("diff"),
    owner: text,
    dir: text,
    changes: z.object({ top: text, against: text }),
    file: z.object({
      path: text,
      oldPath: text.optional(),
      added: z.number().nullable(),
      removed: z.number().nullable(),
      status: z.enum(["added", "modified", "deleted", "renamed", "untracked"]),
    }),
  }),
]);
type StageState = { pins: StageTab[]; groups: Map<string, Group> };
const stageKey = "agent-team.stage.tabs.v1";
const savedTabs = z
  .array(savedContent.nullable().catch(null))
  .transform((tabs) => tabs.filter((tab) => tab !== null));
const savedGroup = z.object({
  tabs: savedTabs,
  active: z.string().optional(),
  maximized: z.boolean().optional(),
});

function readStage(): StageState {
  try {
    const saved = z
      .object({
        pins: savedTabs,
        groups: z.array(z.tuple([text, savedGroup])),
      })
      .parse(JSON.parse(readSetting(stageKey) ?? "{}"));
    const tab = (content: StageContent) => ({ ...content, id: stageId(content) });
    return {
      pins: saved.pins.map((content) => ({ ...tab(content), pinned: true })),
      groups: new Map(
        saved.groups.map(([key, value]) => [key, { ...value, tabs: value.tabs.map(tab) }]),
      ),
    };
  } catch {
    return { pins: [], groups: new Map() };
  }
}

function saveStage(state: StageState) {
  const refs = (tabs: StageTab[]) =>
    tabs.flatMap((tab) => {
      if (tab.kind === "trace" || tab.kind === "search") return [];
      const parsed = savedContent.safeParse(tab);
      return parsed.success ? [parsed.data] : [];
    });
  const groups = [...state.groups].slice(-64).map(([key, value]) => {
    const active = value.tabs.find((tab) => tab.id === value.active);
    return [
      key,
      {
        ...value,
        tabs: refs(value.tabs).slice(-48),
        active: active?.kind === "trace" || active?.kind === "search" ? undefined : value.active,
      },
    ];
  });
  writeSetting(stageKey, JSON.stringify({ pins: refs(state.pins), groups }));
}

function visible(state: StageState, scope: string): Group {
  const local = state.groups.get(scope) ?? empty;
  const tabs = state.pins.length ? [...state.pins, ...local.tabs] : local.tabs;
  const active = tabs.find((tab) => tab.id === local.active) ?? tabs[0];
  return { ...local, active: active?.id, tabs };
}

export function useStageTabs(scope: string) {
  const [state, setState] = useState(readStage);
  useEffect(() => {
    saveStage(state);
  }, [state]);
  const group = visible(state, scope);
  function update(change: (current: Group) => Group) {
    setState((current) => {
      const previous = visible(current, scope);
      const next = change(previous);
      if (previous === next) return current;
      const shared = (tab: StageTab) => tab.pinned && tab.kind !== "trace" && tab.kind !== "search";
      const pins = next.tabs.filter(shared);
      const ids = new Set(pins.map((tab) => tab.id));
      const groups = new Map(current.groups);
      // A previously open destination in another conversation must not
      // reappear as a duplicate when pinned or when that pin is removed.
      for (const [key, value] of groups) {
        if (value.tabs.some((tab) => ids.has(tab.id)))
          groups.set(key, { ...value, tabs: value.tabs.filter((tab) => !ids.has(tab.id)) });
      }
      groups.delete(scope);
      if (next.tabs.length)
        groups.set(scope, { ...next, tabs: next.tabs.filter((tab) => !shared(tab)) });
      return { pins, groups };
    });
  }
  return {
    ...group,
    selection: group.tabs.find((tab) => tab.id === group.active),
    open(content: StageContent) {
      const id = stageId(content);
      update((current) => {
        const index = current.tabs.findIndex((tab) => tab.id === id);
        const tab = { ...content, id, pinned: index >= 0 ? current.tabs[index].pinned : undefined };
        const tabs = [...current.tabs];
        tabs[index >= 0 ? index : tabs.length] = tab;
        return { ...current, tabs, active: id };
      });
    },
    select(id: string) {
      update((current) => (current.active === id ? current : { ...current, active: id }));
    },
    close(action: CloseAction, id?: string) {
      update((current) => closeStageTabs(current, action, id));
    },
    pin(id: string) {
      update((current) => {
        const next = current.tabs.map((tab) =>
          tab.id === id ? { ...tab, pinned: !tab.pinned } : tab,
        );
        return {
          ...current,
          tabs: [...next.filter((tab) => tab.pinned), ...next.filter((tab) => !tab.pinned)],
        };
      });
    },
    maximize(value?: boolean) {
      update((current) => ({ ...current, maximized: value ?? !current.maximized }));
    },
  };
}

export type StageTabs = ReturnType<typeof useStageTabs>;
