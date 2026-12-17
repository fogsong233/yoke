import { useEffect, useMemo, useRef, useCallback, useSyncExternalStore, useState } from "react";
import { useServer, type Workspace } from "./state/useServer";
import { NavigationContext, useNavigation, type Navigation } from "./core/navigation";
import { useDraftStorage } from "./state/drafts";
import { getAppearance, subscribeAppearance } from "./appearance";
import { SettingsDialog } from "./workspace/SettingsDialog";
import { readSetting } from "./core/settings";
import { WidgetsContext } from "./ui/widgets";
import { WorkspaceUI } from "./WorkspaceUI";
import { closePeerConnections, focusPeer, syncPeerWorkspaces } from "./panels/browser-peer-pool";
export { GitBar } from "./workspace/GitBar";
export { EventItem, SubAgentItem, StepGroup, MessageItem, BannerItem } from "./chat/messages";
export { AddAgentDialog, CreateWorkspaceDialog, ConfirmDialog } from "./workspace/dialogs";
export { Sidebar } from "./sidebar/Sidebar";

// The selected workspace and its unsent content must outlive a theme's root.
export function useDrafts(workspaces: Workspace[], nav: Navigation) {
  const activeWsId = nav.route.workspace ?? null;
  const setActiveWsId = useCallback(
    (value: string | null | ((current: string | null) => string | null)) => {
      const route = nav.route;
      const id = typeof value === "function" ? value(route.workspace ?? null) : value;
      if (id === (route.workspace ?? null)) return;
      nav.navigate(
        {
          ...route,
          workspace: id ?? undefined,
          add: undefined,
          file: undefined,
          agents: undefined,
          drawer: undefined,
          sent: undefined,
          message: undefined,
          maximized: undefined,
        },
        "replace",
      );
    },
    [nav],
  );
  const activeWsIdRef = useRef(activeWsId);
  activeWsIdRef.current = activeWsId;
  const [hasInput, setHasInput] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(new Map<string, string>());
  const [sending, setSending] = useState(sendingRef.current);
  const markSending = useCallback((id: string, label?: string) => {
    const next = new Map(sendingRef.current);
    if (label) next.set(id, label);
    else next.delete(id);
    sendingRef.current = next;
    setSending(next);
  }, []);
  // Streaming replaces the workspace array without changing membership.
  const ids = workspaces.map((w) => w.id).join("\0");
  const workspaceIds = useMemo(() => new Set(ids ? ids.split("\0") : []), [ids]);
  const storage = useDraftStorage(activeWsId, workspaceIds);
  return {
    workspaceIds,
    activeWsId,
    setActiveWsId,
    activeWsIdRef,
    ...storage,
    textareaRef,
    hasInput,
    setHasInput,
    sendingRef,
    sending,
    markSending,
  };
}

export function App() {
  const server = useServer();
  const { nav, route } = useNavigation(readSetting("activeWsId"));
  const drafts = useDrafts(server.workspaces, nav);
  const activeId = route.file?.owner ?? route.workspace;
  const active = server.workspaces.find((ws) => ws.id === activeId && !ws.archivedAt);
  const activeHost = active?.task ? undefined : active?.hostId;
  const peerOnline =
    !!activeHost &&
    server.connected &&
    server.hosts.some((host) => host.id === activeHost && host.connected);
  useEffect(() => {
    syncPeerWorkspaces(
      server.workspaces.filter((w) => !w.task),
      server.hosts,
      server.connected,
    );
  }, [server.workspaces, server.hosts, server.connected]);
  useEffect(() => {
    if (activeId && activeHost && peerOnline) return focusPeer(activeId, activeHost);
  }, [activeId, activeHost, peerOnline]);
  useEffect(() => {
    window.addEventListener("pagehide", closePeerConnections);
    return () => {
      window.removeEventListener("pagehide", closePeerConnections);
      closePeerConnections();
    };
  }, []);
  const { theme } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const openSettings = useCallback(() => nav.patch({ settings: "General" }), [nav]);
  const closeSettings = useCallback(() => nav.patch({ settings: undefined }, "close"), [nav]);
  const props = { server, openSettings, nav, drafts };
  const workspace = <WorkspaceUI {...props} />;
  return (
    <NavigationContext.Provider value={nav}>
      <WidgetsContext.Provider value={theme.widgets ?? {}}>
        {theme.Root ? <theme.Root {...props}>{workspace}</theme.Root> : workspace}
        {route.settings && (server.initialized || route.settings === "Appearance") && (
          <SettingsDialog
            selectedTab={route.settings}
            peerWorkspaces={
              route.settings === "P2P" ? server.workspaces.filter((w) => !w.task) : undefined
            }
            activeId={route.file?.owner ?? route.workspace}
            connected={server.connected}
            onTab={(settings) => nav.patch({ settings }, "replace")}
            centerSettings={!server.managedCenter}
            hosts={server.hosts}
            models={server.models}
            onClose={closeSettings}
          />
        )}
      </WidgetsContext.Provider>
    </NavigationContext.Provider>
  );
}
