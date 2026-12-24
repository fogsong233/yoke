import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { routeHash } from "../core/navigation";
import { readSetting, writeSetting } from "../core/settings";
import type { Workspace } from "../state/useServer";
import type { ShellProps } from "./types";

const key = "agent-team.openConversations";
const previousKey = "agent-team.workbench.tabs";
const empty: string[] = [];

function readOpenIds(): string[] | null {
  try {
    const stored = readSetting(key);
    const data: unknown = JSON.parse(stored ?? readSetting(previousKey) ?? "null");
    if (!Array.isArray(data)) return null;
    const ids = stored
      ? data
      : data.flatMap((entry: { kind?: string; id?: unknown } | null) =>
          entry?.kind === "workspace" ? [entry.id] : [],
        );
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  } catch {
    return null;
  }
}

export function isTemporary(workspace: Workspace) {
  return !!workspace.task && !workspace.projectLink;
}

export function useOpenConversations({ nav, server, controllers: { session } }: ShellProps) {
  const { activeWs, sortedWorkspaces, openWorkspace } = session;
  const [stored, remember] = useState(readOpenIds);
  const byId = useMemo(
    () => new Map(server.workspaces.map((ws) => [ws.id, ws])),
    [server.workspaces],
  );
  const route = nav.route;
  const activeId = activeWs?.id;
  const ids = stored ?? empty;
  const openIds = useMemo(() => {
    const known = ids.filter((id) => byId.has(id));
    if (activeId && !known.includes(activeId)) known.push(activeId);
    return known.length === ids.length && known.every((id, i) => id === ids[i]) ? ids : known;
  }, [byId, ids, activeId]);

  useLayoutEffect(() => {
    if (!server.initialized || nav.route !== route) return;
    if (route.workspace && !activeId) {
      nav.patch(
        {
          workspace: openIds[0],
          panel: undefined,
          file: undefined,
          agents: undefined,
          message: undefined,
          add: undefined,
          sent: undefined,
          maximized: undefined,
        },
        "replace",
      );
    } else if (!route.workspace && routeHash(route) === "#/") {
      const last = readSetting("activeWsId");
      const candidate =
        stored === null
          ? ((last && byId.get(last)) || sortedWorkspaces.find((ws) => ws.archivedAt == null))?.id
          : last && openIds.includes(last)
            ? last
            : openIds[0];
      if (candidate) nav.patch({ workspace: candidate }, "replace");
    }
    if (openIds !== ids || stored === null) remember(openIds);
  }, [activeId, byId, ids, nav, openIds, route, server.initialized, sortedWorkspaces, stored]);

  useEffect(() => {
    if (stored === null || !server.initialized) return;
    writeSetting(key, JSON.stringify(stored));
    if (readSetting(previousKey) !== null) writeSetting(previousKey, null);
  }, [server.initialized, stored]);

  function close(id: string) {
    const index = openIds.indexOf(id);
    if (index < 0) return;
    remember(openIds.filter((entry) => entry !== id));
    if (nav.route.workspace === id) {
      const next = openIds[index + 1] ?? openIds[index - 1];
      if (next) openWorkspace(next);
      else nav.navigate({}, "replace");
    }
  }

  return { openIds, close, open: openWorkspace };
}

export type OpenConversations = ReturnType<typeof useOpenConversations>;
