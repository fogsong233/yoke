import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ThemeProps } from "../../appearance";
import { routeHash, type Route } from "../../core/navigation";
import { readSetting, writeSetting } from "../../core/settings";
import type { Project, Workspace } from "../../state/useServer";

export type TabMode = "chat" | "board";
type Tab =
  { kind: "workspace"; id: string; mode: TabMode } | { kind: "project"; id: string; mode: "board" };

export type EditorTab = {
  key: string;
  name: string;
  mode: TabMode;
  workspace?: Workspace;
  project?: Project;
};

const storageKey = "agent-team.workbench.tabs";
const noTabs: Tab[] = [];
const tabKey = ({ kind, id }: Tab) => `${kind}:${id}`;
const workspaceTab = (id: string, mode: TabMode = "chat"): Tab => ({ kind: "workspace", id, mode });

function readTabs(): Tab[] | null {
  try {
    const raw: unknown = JSON.parse(readSetting(storageKey) ?? "null");
    if (!Array.isArray(raw)) return null;
    const tabs = new Map<string, Tab>();
    for (const value of raw) {
      const entry = value as Partial<Tab> | null;
      if (typeof entry?.id !== "string" || !entry.id) continue;
      const { id, kind, mode } = entry;
      if (kind === "workspace" && (mode === "chat" || mode === "board")) {
        const tab = workspaceTab(id, mode);
        if (!tabs.has(tabKey(tab))) tabs.set(tabKey(tab), tab);
      } else if (kind === "project" && mode === "board") {
        const tab: Tab = { kind, id, mode };
        tabs.set(tabKey(tab), tab);
      }
    }
    return [...tabs.values()];
  } catch {
    return null;
  }
}

function boardTab(
  project: Project,
  workspace: Workspace | undefined,
  tabs: Tab[],
  workspaces: Map<string, Workspace>,
): Tab {
  if (workspace?.projectLink?.projectId === project.id) return workspaceTab(workspace.id, "board");
  const members = [...workspaces.values()].filter((w) => w.projectLink?.projectId === project.id);
  const leader =
    members.find((w) => w.id === project.leadWorkspaceId) ??
    members.find((w) => w.projectLink?.role === "lead");
  const open = tabs.filter(
    (tab) =>
      tab.kind === "workspace" && workspaces.get(tab.id)?.projectLink?.projectId === project.id,
  );
  const target = open.find((tab) => tab.id === leader?.id) ?? open[0] ?? leader ?? members[0];
  return target
    ? workspaceTab(target.id, "board")
    : { kind: "project", id: project.id, mode: "board" };
}

function rememberTab(tabs: Tab[], active: Tab, projectId?: string) {
  const index = tabs.findIndex((tab) => tabKey(tab) === tabKey(active));
  const placeholder =
    active.kind === "workspace" && projectId
      ? tabs.findIndex((tab) => tab.kind === "project" && tab.id === projectId)
      : -1;
  if (placeholder < 0 && tabs[index]?.mode === active.mode) return tabs;
  const next = [...tabs];
  next[index >= 0 ? index : placeholder >= 0 ? placeholder : next.length] = active;
  if (index >= 0 && placeholder >= 0) next.splice(placeholder, 1);
  return next;
}

function adjacentTab(tabs: Tab[], key: string, available: Tab[], rememberedBoard?: string) {
  const survivors = new Map(available.map((tab) => [tabKey(tab), tab]));
  let index = tabs.findIndex((tab) => tabKey(tab) === key);
  if (index === -1 && rememberedBoard) {
    index = tabs.findIndex(
      (tab) =>
        tab.kind === "workspace" &&
        tab.mode === "board" &&
        tab.id === rememberedBoard &&
        !survivors.has(tabKey(tab)),
    );
  }
  if (index === -1) return undefined;
  const neighbors = [...tabs.slice(index + 1), ...tabs.slice(0, index).reverse()];
  return neighbors.map((tab) => survivors.get(tabKey(tab))).find((tab) => tab !== undefined);
}

function hasForegroundRoute(route: Route) {
  const hash = routeHash(route);
  return hash !== "#/" && hash === routeHash({ ...route, workspace: undefined, board: undefined });
}

export function useEditorTabs({ nav, server, controllers: { session, inspector } }: ThemeProps) {
  const [storedTabs, setTabs] = useState(readTabs);
  const [revealRequests, setRevealRequests] = useState(0);
  const synchronizedRoute = useRef<Route | undefined>(undefined);
  const route = nav.route;
  const { activeWs, sortedWorkspaces, onSelectWorkspace } = session;
  const { boardProject, openBoard: showBoard, closeBoard: hideBoard, fileForWorkspace } = inspector;
  const workspaces = useMemo(
    () => new Map(server.workspaces.map((w) => [w.id, w])),
    [server.workspaces],
  );
  const projects = useMemo(() => new Map(server.projects.map((p) => [p.id, p])), [server.projects]);
  const tabsBeforeSync = storedTabs ?? noTabs;
  const retained = tabsBeforeSync.flatMap((tab) => {
    if (tab.kind === "project") return projects.has(tab.id) ? [tab] : [];
    const workspace = workspaces.get(tab.id);
    if (!workspace) return [];
    const projectId = workspace.projectLink?.projectId;
    return [
      tab.mode === "board" && (!projectId || !projects.has(projectId)) ? workspaceTab(tab.id) : tab,
    ];
  });
  const available =
    retained.length === tabsBeforeSync.length &&
    retained.every((tab, i) => tab === tabsBeforeSync[i])
      ? tabsBeforeSync
      : retained;
  const missingProject = server.initialized && !!route.board && !boardProject;
  const detached =
    !!boardProject &&
    !!activeWs &&
    !activeWs.projectLink &&
    tabsBeforeSync.some(
      (tab) => tab.kind === "workspace" && tab.id === activeWs.id && tab.mode === "board",
    );
  const active = missingProject
    ? undefined
    : boardProject && !detached
      ? boardTab(boardProject, activeWs, available, workspaces)
      : activeWs && workspaceTab(activeWs.id);
  const activeKey = active && tabKey(active);
  const tabs = active ? rememberTab(available, active, boardProject?.id) : available;

  const navigateTo = useCallback(
    (tab: Tab | undefined, transition: "open" | "replace" | "restore" = "open") => {
      if (!tab && transition !== "restore") {
        nav.navigate({}, "replace");
        return;
      }
      const workspace = tab?.kind === "workspace" ? workspaces.get(tab.id) : undefined;
      const id = workspace?.id;
      const board =
        tab?.kind === "project"
          ? tab.id
          : tab?.mode === "board"
            ? workspace?.projectLink?.projectId
            : undefined;
      const current = nav.route;
      const { workspace: previous, drawer, devices } = current;
      const opening = transition === "open";
      if (opening && !drawer && !devices && previous === id && board) {
        showBoard(board);
        return;
      }
      if (id && !board && opening) {
        if (previous === id && current.board && !drawer && !devices) hideBoard();
        else onSelectWorkspace(id);
        return;
      }
      const restoring = transition === "restore";
      const panel = workspace && !workspace.task ? current.panel : undefined;
      const next = {
        ...current,
        workspace: id,
        board,
        panel,
        file: id && panel === "files" ? fileForWorkspace(id) : undefined,
        drawer: restoring ? drawer : undefined,
        devices: restoring ? devices : undefined,
        add: undefined,
        agents: undefined,
        sent: undefined,
        message: undefined,
        maximized: undefined,
      };
      if (restoring && routeHash(next) !== routeHash(current)) return;
      nav.navigate(next, opening && !drawer && !devices ? "push" : "replace");
    },
    [nav, workspaces, showBoard, hideBoard, onSelectWorkspace, fileForWorkspace],
  );

  useLayoutEffect(() => {
    if (!server.initialized || nav.route !== route) return;
    const previous = synchronizedRoute.current;
    synchronizedRoute.current = route;
    const restoring = !previous;
    const removedBoardWorkspace =
      !!route.board &&
      !!route.workspace &&
      !activeWs &&
      previous?.board === route.board &&
      previous.workspace === route.workspace;
    const invalidBoard = missingProject || removedBoardWorkspace;
    const surviving = invalidBoard ? available : tabs;
    const returningFromForeground =
      surviving.length > 0 &&
      previous !== undefined &&
      !!(previous.workspace || previous.board) &&
      hasForegroundRoute(previous) &&
      routeHash(route) === "#/";
    if (surviving !== storedTabs) setTabs(surviving);
    if (detached) nav.patch({ board: undefined }, "replace");
    else if (!invalidBoard && boardProject && active) {
      const id = active.kind === "workspace" ? active.id : undefined;
      if (id !== route.workspace) {
        const panel = id && !workspaces.get(id)?.task ? route.panel : undefined;
        nav.patch(
          {
            workspace: id,
            panel,
            file: id && panel === "files" ? fileForWorkspace(id) : undefined,
          },
          "replace",
        );
      }
    } else if (
      invalidBoard ||
      (!route.board && !activeWs && (route.workspace || restoring || returningFromForeground))
    ) {
      const remembered = activeWs?.id ?? readSetting("activeWsId");
      const resumed = returningFromForeground
        ? surviving.find((tab) =>
            tab.kind === "workspace" ? tab.id === previous.workspace : tab.id === previous.board,
          )
        : undefined;
      const preferred =
        invalidBoard || (restoring && !route.workspace) || returningFromForeground
          ? surviving.find((tab) => tab.kind === "workspace" && tab.id === remembered)
          : undefined;
      const neighbor =
        invalidBoard && !activeWs
          ? adjacentTab(
              tabsBeforeSync,
              route.workspace ? `workspace:${route.workspace}` : `project:${route.board}`,
              surviving,
              route.workspace ? undefined : (remembered ?? undefined),
            )
          : undefined;
      let next: Tab | undefined = neighbor ?? resumed ?? preferred ?? surviving[0];
      if (!next && !invalidBoard && (route.workspace || storedTabs === null)) {
        const fallback = workspaces.get(remembered ?? "") ?? sortedWorkspaces[0];
        if (fallback) next = workspaceTab(fallback.id);
      }
      if (next || invalidBoard || route.workspace)
        navigateTo(next, hasForegroundRoute(route) ? "restore" : "replace");
    }
  }, [
    server.initialized,
    nav,
    route,
    tabs,
    tabsBeforeSync,
    available,
    storedTabs,
    active,
    activeWs,
    boardProject,
    detached,
    missingProject,
    workspaces,
    fileForWorkspace,
    navigateTo,
    sortedWorkspaces,
  ]);

  useEffect(() => {
    if (server.initialized && storedTabs) writeSetting(storageKey, JSON.stringify(storedTabs));
  }, [server.initialized, storedTabs]);

  function activate(tab: Tab) {
    if (tabKey(tab) === activeKey) setRevealRequests((count) => count + 1);
    navigateTo(tab);
  }

  function select(key: string, mode?: TabMode) {
    const tab = tabs.find((entry) => tabKey(entry) === key);
    if (!tab || (key === activeKey && mode === undefined)) return;
    activate(tab.kind === "workspace" && mode ? workspaceTab(tab.id, mode) : tab);
  }

  function close(key: string) {
    const index = tabs.findIndex((tab) => tabKey(tab) === key);
    if (index < 0) return;
    setTabs(tabs.filter((_, i) => i !== index));
    if (key === activeKey) navigateTo(tabs[index + 1] ?? tabs[index - 1], "replace");
  }

  return {
    activeKey,
    revealRequests,
    entries: tabs.flatMap((tab): EditorTab[] => {
      const workspace = tab.kind === "workspace" ? workspaces.get(tab.id) : undefined;
      const project = projects.get(
        tab.kind === "project" ? tab.id : (workspace?.projectLink?.projectId ?? ""),
      );
      const name = workspace?.name ?? project?.name;
      return name === undefined
        ? []
        : [{ key: tabKey(tab), mode: tab.mode, name, workspace, project }];
    }),
    select,
    close,
    openWorkspace: (id: string) =>
      activate(tabs.find((tab) => tab.kind === "workspace" && tab.id === id) ?? workspaceTab(id)),
    openBoard: (id: string) => {
      const project = projects.get(id);
      if (project) activate(boardTab(project, activeWs, tabs, workspaces));
    },
    closeBoard: () => {
      if (active?.kind === "project") close(tabKey(active));
      else hideBoard();
    },
  };
}

export type EditorTabsModel = ReturnType<typeof useEditorTabs>;
