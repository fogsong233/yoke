import { t as uiText, useLocale } from "../i18n";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { SurfaceContext } from "../surface/surface-context";
import type { SurfaceInfo } from "../surface/types";
import { resolveCrossDeviceFileOwner } from "../core/file-target";
import { agentState } from "../workspace/agents";
import { Tool } from "../ui/Tool";
import type { Content } from "../layout";
import type { StudioProps } from "./types";
import type { Workspace, AgentInfo } from "../state/useServer";

type Actor = { workspace: Workspace; agent: AgentInfo };
type Lens = { owner: string; id: string; origin: string; paused: boolean };
export function agentResource(
  { workspace, agent }: Actor,
  surfaces: SurfaceInfo[],
  server: StudioProps["server"],
): Content | undefined {
  const screen = surfaces.find(
    (s) => s.controller?.workspaceId === workspace.id && s.controller.agentId === agent.id,
  );
  if (screen)
    return { kind: "screen", hostId: screen.hostId, surfaceId: screen.id, title: screen.title };
  for (let i = workspace.messages.length - 1; i >= 0; i--) {
    const msg = workspace.messages[i];
    if (msg.kind !== "agent" || msg.agentId !== agent.id) continue;
    const events = msg.events ?? [];
    for (let j = events.length - 1; j >= 0; j--) {
      const event = events[j];
      if (event.kind !== "tool_use") continue;
      const path = event.toolInput?.file_path ?? event.toolInput?.file_paths?.[0];
      if (path) {
        const target = resolveCrossDeviceFileOwner({
          refPath: path,
          sourceWsId: workspace.id,
          workspaces: server.workspaces,
          projects: server.projects,
          hosts: server.hosts,
        });
        if (target.kind === "workspace")
          return { kind: "file", owner: target.workspaceId, ref: { path } };
      }
      const command = event.toolInput?.command;
      if (command && event.toolUseId)
        return {
          kind: "trace",
          trace: {
            id: event.toolUseId,
            command,
            title: event.toolName ?? uiText("command"),
            output: event.toolResult ?? "",
            durationMs: event.durationMs,
            error: event.toolResultIsError,
          },
        };
    }
    break;
  }
  if (workspace.view)
    return {
      kind: "plugin",
      owner: workspace.id,
      viewId: workspace.view.viewId,
      title: workspace.name,
    };
}

export function useFollow(
  { server, controllers: { session, inspector } }: StudioProps,
  scope: string,
) {
  const [lens, set] = useState<Lens>();
  const [carry, setCarry] = useState<Content>();
  const { surfaces } = useContext(SurfaceContext);
  const actors = inspector.tasks.sessions
    .filter((w) => w.archivedAt == null && w.view?.mode !== "standalone")
    .flatMap((workspace) => workspace.agents.map((agent) => ({ workspace, agent })));
  const current = actors.find((a) => a.workspace.id === lens?.owner && a.agent.id === lens?.id);
  const { activeWs, selectMember } = session;
  const following = current && current.workspace.id === activeWs?.id ? current : undefined;
  const paused = !!lens?.paused;
  function hold() {
    set((prev) => (prev && !prev.paused ? { ...prev, paused: true } : prev));
  }
  function leave(next?: string, target: "chat" | "layout" = "layout") {
    if (lens) selectMember(null);
    set(undefined);
    if (next && next !== activeWs?.id) session.openWorkspace(next, target);
  }
  function choose(actor?: Actor, keep?: Content) {
    if (!actor) {
      setCarry(keep);
      leave(lens?.origin);
      return;
    }
    const { workspace, agent } = actor;
    if (lens && actor.workspace.id !== lens.owner) selectMember(null);
    set({
      owner: workspace.id,
      id: agent.id,
      origin: lens?.origin ?? activeWs?.id ?? workspace.id,
      paused: false,
    });
    if (workspace.id !== activeWs?.id) session.openWorkspace(workspace.id, "layout");
  }
  const watching = !!following;
  useLayoutEffect(() => {
    if (!lens) return;
    if (!watching) {
      set(undefined);
      return;
    }
    selectMember(lens.id);
  }, [lens, watching, selectMember]);
  useEffect(() => {
    if (!watching || paused) return;
    const onSelection = () => {
      const selection = getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        document.querySelector("main")?.contains(selection.anchorNode)
      )
        hold();
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [watching, paused]);
  const latest =
    following &&
    following.workspace.messages
      .slice()
      .reverse()
      .find((m) => m.kind === "agent" && m.agentId === following.agent.id);
  const details = following && !paused && latest?.detail === "summary" ? latest.id : undefined;
  const { onLoadDetails } = session;
  useEffect(() => {
    if (details && server.connected) onLoadDetails(details);
  }, [details, server.connected, server.connectionGeneration, onLoadDetails]);
  const resource = following && !paused ? agentResource(following, surfaces, server) : undefined;
  return {
    actors,
    following,
    paused,
    hold,
    choose,
    leave,
    resource,
    carry,
    setCarry,
    scope: following ? JSON.stringify([scope, following.workspace.id, following.agent.id]) : scope,
  };
}

export function FollowControls({
  view,
  selection,
}: {
  view: ReturnType<typeof useFollow>;
  selection?: Content;
}) {
  useLocale();
  const { following, choose, hold, paused } = view;
  if (!following) return null;
  return (
    <div className="follow-actions">
      <Tool
        label={paused ? uiText("resumeFollowing") : uiText("pauseFollowing")}
        icon={paused ? "play" : "pause"}
        onClick={() => (paused ? choose(following) : hold())}
      />
      <small>
        {following.agent.name} · {paused ? uiText("paused") : agentState(following.agent)}
      </small>
      <Tool
        label={uiText("keepInWorkspace")}
        icon="pin"
        disabled={!selection || selection.kind === "panel"}
        onClick={() => choose(undefined, selection)}
      />
      <Tool label={uiText("stopFollowing")} icon="close" onClick={() => choose()} />
    </div>
  );
}
