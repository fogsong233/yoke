import { useState } from "react";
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
  | { kind: "plugin"; viewId: string; title: string }
  | { kind: "screen"; hostId: string; title: string }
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
      return JSON.stringify([tab.kind, tab.viewId]);
    case "board":
      return JSON.stringify([tab.kind, tab.projectId]);
    case "screen":
      return JSON.stringify([tab.kind, tab.hostId]);
    case "trace":
      return JSON.stringify([tab.kind, tab.trace.id]);
    case "search":
      return JSON.stringify([tab.kind, tab.requestId]);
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

export function useStageTabs(scope: string) {
  const [groups, setGroups] = useState(() => new Map<string, Group>());
  const group = groups.get(scope) ?? empty;
  function update(change: (current: Group) => Group) {
    setGroups((current) => {
      const previous = current.get(scope) ?? empty;
      const next = change(previous);
      return previous === next ? current : new Map(current).set(scope, next);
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
