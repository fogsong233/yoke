import { t as uiText } from "../../i18n/runtime";
import { useCallback, useEffect, useMemo, useState } from "react";
import { uploadSnapshot } from "../../dev/debugSnapshot";
import type { HostInfo, Project, Workspace, useServer } from "../../state/useServer";
import { workspaceConversation } from "../conversation";
import type { Navigation } from "../navigation";
import { useComposerController } from "./useComposerController";
import { useDrafts } from "./useDrafts";
import { useInspectorController } from "./useInspectorController";
import { useSessionController } from "./useSessionController";
import { useWorkspaceTree } from "./useWorkspaceTree";

export interface WorkspaceContext {
  nav: Navigation;
  server: ReturnType<typeof useServer>;
  activeWs: Workspace | undefined;
  activeProject: Project | undefined;
  conversation: ReturnType<typeof workspaceConversation> | undefined;
  device: HostInfo | undefined;
  missingDevice: boolean;
  portableOffline: boolean;
  notify: (message: string | null) => void;
}

export type WorkspaceControllers = ReturnType<typeof useWorkspaceControllers>["controllers"];

export function useWorkspaceControllers(
  server: WorkspaceContext["server"],
  nav: Navigation,
  filterMembers: boolean,
  autoSelectWorkspace = true,
) {
  const drafts = useDrafts(server.workspaces, nav);
  const activeWs = server.workspaces.find((w) => w.id === drafts.activeWsId);
  const conversation = useMemo(() => activeWs && workspaceConversation(activeWs), [activeWs]);
  const activeProject = server.projects.find((p) => p.id === conversation?.projectLink?.projectId);
  const device = conversation
    ? server.hosts.find((host) => host.id === conversation.execution.hostId)
    : server.hosts[0];
  const missingDevice =
    !!conversation &&
    !device &&
    (conversation.execution.hostId !== "local" || server.hosts.length > 0);
  const record = conversation?.record;
  const portableOffline =
    record?.kind === "node" &&
    !server.hosts.some((host) => host.id === record.hostId && host.connected);
  const [notice, notify] = useState<string | null>(null);
  useEffect(() => {
    if (drafts.failed) notify(uiText("browserStorageUnavailableYourLatestDraftMay"));
  }, [drafts.failed]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  const { lastError, clearError } = server;
  useEffect(() => {
    if (!lastError) return;
    const timer = setTimeout(clearError, 6000);
    return () => clearTimeout(timer);
  }, [lastError, clearError]);
  const takeSnapshot = useCallback(() => {
    uploadSnapshot().then(
      (path) => notify(uiText("snapshotSaved", { path })),
      (error) =>
        notify(
          uiText("snapshotFailed", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        ),
    );
  }, []);
  const context: WorkspaceContext = {
    server,
    nav,
    activeWs,
    activeProject,
    conversation,
    device,
    missingDevice,
    portableOffline,
    notify,
  };
  const inspector = useInspectorController(context);
  const session = useSessionController(
    context,
    drafts,
    inspector,
    filterMembers,
    autoSelectWorkspace,
  );
  const composer = useComposerController(context, drafts, session, inspector);
  const tree = useWorkspaceTree(context, session);
  return {
    drafts,
    controllers: { inspector, session, composer, tree, notice, notify, takeSnapshot },
  };
}
