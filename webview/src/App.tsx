import { useEffect, useCallback, useSyncExternalStore } from "react";
import { useServer } from "./state/useServer";
import { NavigationContext, useNavigation } from "./core/navigation";
import { useWorkspaceControllers } from "./core/controllers/useWorkspaceControllers";
import { getAppearance, subscribeAppearance } from "./appearance";
import { SettingsDialog } from "./workspace/SettingsDialog";
import { readSetting } from "./core/settings";
import { WidgetsContext } from "./ui/widgets";
import { WorkspaceUI } from "./WorkspaceUI";
import { closePeerConnections, focusPeer, syncPeerWorkspaces } from "./panels/browser-peer-pool";
import { SurfaceProvider } from "./surface/SurfaceProvider";
import { detectLocalNode } from "./surface/local-node";
import "./standalone-settings.css";
export { GitBar } from "./workspace/GitBar";
export { EventItem, SubAgentItem, StepGroup, MessageItem, BannerItem } from "./chat/messages";
export { AddAgentDialog, CreateWorkspaceDialog, ConfirmDialog } from "./workspace/dialogs";
export { Sidebar } from "./sidebar/Sidebar";
export { useDrafts } from "./core/controllers/useDrafts";

export function App() {
  const server = useServer();
  const { theme } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const workbench = theme.id === "workbench";
  const { nav, route } = useNavigation(workbench ? null : readSetting("activeWsId"));
  const standalone = !!(theme.standalone && theme.Root);
  const { drafts, controllers } = useWorkspaceControllers(
    server,
    nav,
    standalone || theme.layout === "expressive",
    !workbench,
  );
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
  useEffect(() => {
    if (standalone && route.look) nav.patch({ look: undefined, settings: "Appearance" }, "replace");
  }, [standalone, route.look, nav]);
  const openSettings = useCallback(() => nav.patch({ settings: "General" }), [nav]);
  const closeSettings = useCallback(() => nav.patch({ settings: undefined }, "close"), [nav]);
  const props = { server, openSettings, nav, drafts, controllers };
  const Root = theme.Root;
  return (
    <NavigationContext.Provider value={nav}>
      <SurfaceProvider center={server.surfaceCenter}>
        <WidgetsContext.Provider value={theme.widgets ?? {}}>
          {Root ? (
            standalone ? (
              <Root {...props} />
            ) : (
              <Root {...props}>
                <WorkspaceUI {...props} />
              </Root>
            )
          ) : (
            <WorkspaceUI {...props} />
          )}
          {route.settings &&
            (server.initialized ||
              route.settings === "Appearance" ||
              (route.settings === "Devices" && server.managedCenter) ||
              detectLocalNode()) && (
              <div data-standalone-settings={standalone ? "" : undefined}>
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
                  onRefreshModels={server.refreshModels}
                  refreshingModels={server.refreshingModels}
                  onClose={closeSettings}
                />
              </div>
            )}
        </WidgetsContext.Provider>
      </SurfaceProvider>
    </NavigationContext.Provider>
  );
}
