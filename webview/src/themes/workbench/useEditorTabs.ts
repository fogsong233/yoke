import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ThemeProps } from "../../appearance";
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

export function useEditorTabs({
  nav,
  server,
  controllers: { session, inspector },
  drafts,
}: ThemeProps) {
  const [storedTabs, setTabs] = useState(readTabs);
  const [revealRequests, setRevealRequests] = useState(0);
  const restored = useRef(false);
  const route = nav.route;
  const { activeWs, sortedWorkspaces, onSelectWorkspace } = session;
  const { boardProject, openBoard: showBoard, closeBoard: hideBoard, fileForWorkspace } = inspector;
  const { setActiveWsId } = drafts;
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
  const detached =
    !!boardProject &&
    !!activeWs &&
    !activeWs.projectLink &&
    tabsBeforeSync.some(
      (tab) => tab.kind === "workspace" && tab.id === activeWs.id && tab.mode === "board",
    );
  const active =
    boardProject && !detached
      ? boardTab(boardProject, activeWs, available, workspaces)
      : activeWs && workspaceTab(activeWs.id);
  const activeKey = active && tabKey(active);
  const tabs = active ? rememberTab(available, active, boardProject?.id) : available;

  const navigateTo = useCallback(
    (tab: Tab | undefined, replace = false) => {
      if (!tab) {
        nav.navigate({}, "replace");
        return;
      }
      const workspace = tab.kind === "workspace" ? workspaces.get(tab.id) : undefined;
      const id = workspace?.id;
      const board =
        tab.kind === "project"
          ? tab.id
          : tab.mode === "board"
            ? workspace?.projectLink?.projectId
            : undefined;
      const { workspace: previous, drawer, devices } = nav.route;
      if (!replace && !drawer && !devices && previous === id && board) {
        showBoard(board);
        return;
      }
      if (id && !board && !replace) {
        if (previous === id && nav.route.board && !drawer && !devices) hideBoard();
        else onSelectWorkspace(id);
        return;
      }
      const panel = workspace && !workspace.task ? nav.route.panel : undefined;
      nav.patch(
        {
          workspace: id,
          board,
          panel,
          file: id && panel === "files" ? fileForWorkspace(id) : undefined,
          drawer: undefined,
          devices: undefined,
          agents: undefined,
          sent: undefined,
          message: undefined,
          maximized: undefined,
        },
        replace || drawer || devices ? "replace" : "push",
      );
    },
    [nav, workspaces, showBoard, hideBoard, onSelectWorkspace, fileForWorkspace],
  );

  useLayoutEffect(() => {
    if (!server.initialized || nav.route !== route) return;
    const restoring = !restored.current;
    restored.current = true;
    if (tabs !== storedTabs) setTabs(tabs);
    if (detached) nav.patch({ board: undefined }, "replace");
    else if (boardProject && active) {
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
    } else if (!route.board && !activeWs && (route.workspace || restoring)) {
      const remembered = readSetting("activeWsId");
      const preferred =
        restoring && !route.workspace
          ? tabs.find((tab) => tab.kind === "workspace" && tab.id === remembered)
          : undefined;
      const next = preferred ?? tabs[0];
      if (next?.mode === "board") navigateTo(next, true);
      else if (next) setActiveWsId(next.id);
      else if (route.workspace || storedTabs === null) {
        const fallback = workspaces.get(remembered ?? "") ?? sortedWorkspaces[0];
        setActiveWsId(fallback?.id ?? null);
      }
    }
  }, [
    server.initialized,
    nav,
    route,
    tabs,
    storedTabs,
    active,
    activeWs,
    boardProject,
    detached,
    workspaces,
    fileForWorkspace,
    navigateTo,
    setActiveWsId,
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
    if (key === activeKey) navigateTo(tabs[index + 1] ?? tabs[index - 1], true);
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
