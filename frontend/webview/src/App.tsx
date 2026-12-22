import { PluginContext } from "./plugin/PluginView";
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
  const pluginWs = controllers.session.activeWs;
  const pluginWsId = pluginWs?.id;
  const pluginProjectId = pluginWs?.projectLink?.projectId;
  const { pluginsEnabled, pluginChange, sendPlugin, connected, connectionGeneration } = server;
  const refreshPlugin = useCallback(() => {
    if (pluginsEnabled && connected && pluginWsId && pluginProjectId)
      sendPlugin({ type: "plugin_state", workspaceId: pluginWsId });
  }, [pluginsEnabled, connected, pluginWsId, pluginProjectId, sendPlugin]);
  useEffect(() => {
    if (!pluginsEnabled || !connected || !pluginWsId || !pluginProjectId) return;
    refreshPlugin();
    const timer = setInterval(() => {
      if (!document.hidden) refreshPlugin();
    }, 15_000);
    return () => clearInterval(timer);
  }, [refreshPlugin, pluginsEnabled, connected, connectionGeneration, pluginWsId, pluginProjectId]);
  useEffect(() => {
    if (
      pluginChange &&
      (pluginChange.workspaceId === pluginWsId || pluginChange.projectId === pluginProjectId)
    )
      refreshPlugin();
  }, [pluginChange, pluginWsId, pluginProjectId, refreshPlugin]);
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
        <PluginContext.Provider
          value={{
            workspaceId: connected && !pluginWs?.archivedAt ? pluginWsId : undefined,
            send: sendPlugin,
            webApp: pluginWsId ? server.pluginWebApps?.[pluginWsId] : undefined,
            actionReply: pluginWsId ? server.pluginActionReplies?.[pluginWsId] : undefined,
            sendChat:
              pluginWsId && pluginWs?.view?.mode !== "standalone"
                ? async (text, send) => {
                    if (pluginWs?.archivedAt || (send && !connected)) return false;
                    if (send) return server.sendMessage(pluginWsId, text);
                    const composer = controllers.composer;
                    const draft = composer.currentText().trimEnd();
                    composer.setText(draft ? draft + "\n\n" + text : text);
                    return true;
                  }
                : undefined,
          }}
        >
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
                      route.settings === "P2P"
                        ? server.workspaces.filter((w) => !w.task)
                        : undefined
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
        </PluginContext.Provider>
      </SurfaceProvider>
    </NavigationContext.Provider>
  );
}
