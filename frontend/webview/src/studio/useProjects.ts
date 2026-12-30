import { t as uiText, useLocale } from "../i18n";
import { useLayoutEffect, useMemo, useState } from "react";
import { z } from "zod";
import { catalog, type Collection } from "../core/catalog";
import { readSetting, writeSetting } from "../core/settings";
import type { StudioProps } from "./types";

const key = "studio.projects";
const saved = z.object({
  pinned: z.array(z.string()),
  recent: z.array(z.tuple([z.string(), z.string()])),
});
function restore(): z.infer<typeof saved> {
  try {
    return saved.parse(JSON.parse(readSetting(key) ?? "null"));
  } catch {
    return { pinned: [], recent: [] };
  }
}

export function useProjects({ server, controllers: { session }, nav }: StudioProps) {
  const [state, setState] = useState(restore);
  const { workspaces, projects, initialized } = server;
  useLocale();
  const temporaryName = uiText("temporaryChats");
  const groups = useMemo(
    () => catalog(workspaces, projects, temporaryName),
    [workspaces, projects, temporaryName],
  );
  const id = session.activeWs?.id;
  const active = groups.find(
    (g) => g.sessions.some((w) => w.id === id) || g.archived.some((w) => w.id === id),
  );
  const scope = active?.key;
  const route = nav.route;
  const { recent, pinned } = state;
  function destination(group: Collection) {
    const last = recent.find(([key]) => key === group.key)?.[1];
    return (
      group.sessions.find((w) => w.id === last) ??
      group.sessions.find((w) => w.id === group.project?.leadWorkspaceId) ??
      group.sessions[0] ??
      group.archived[0]
    ).id;
  }
  useLayoutEffect(() => {
    if (!initialized || nav.route !== route) return;
    if (id && scope) {
      if (recent[0]?.[0] !== scope || recent[0][1] !== id)
        setState((current) => ({
          ...current,
          recent: [[scope, id], ...current.recent.filter(([key]) => key !== scope)].slice(
            0,
            100,
          ) as [string, string][],
        }));
    } else if (route.workspace || !Object.values(route).some(Boolean)) {
      const last = readSetting("activeWsId");
      const fallback = (
        workspaces.find((w) => w.id === last) ??
        session.sortedWorkspaces.find((w) => w.archivedAt == null)
      )?.id;
      if (route.workspace !== fallback)
        nav.navigate(fallback ? { workspace: fallback } : {}, "replace");
    }
  }, [id, scope, initialized, route, nav, recent, session.sortedWorkspaces, workspaces]);
  useLayoutEffect(() => {
    writeSetting(key, JSON.stringify(state));
  }, [state]);
  return {
    groups,
    active,
    destination,
    pinned,
    recent: recent.map(([key]) => key),
    pin: (key: string) =>
      setState((current) => ({
        ...current,
        pinned: current.pinned.includes(key)
          ? current.pinned.filter((k) => k !== key)
          : [key, ...current.pinned],
      })),
  };
}
