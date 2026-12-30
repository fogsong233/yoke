import { t as uiText, useLocale } from "../i18n";
import { useEffect } from "react";
import { StreamView } from "../chat/StreamView";
import { Composer } from "../chat/Composer";
import { TraceOpenContext } from "../chat/traceContext";
import { toggleAgentPopover } from "../chat/AgentPopover";
import { PluginApprovals, PluginTriggers, PluginProbes } from "../plugin/PluginView";
import { FolderActivity } from "../workspace/FolderActivity";
import { Tool } from "../ui/Tool";
import { AgentGlyph } from "../workspace/avatar";
import { formatRelative } from "../format";
import type { StudioProps } from "./types";
import type { Content } from "../layout";

export function ConversationActions({
  app,
  plugin,
  open,
}: {
  app: StudioProps;
  plugin?: Extract<Content, { kind: "plugin" }>;
  open: (content: Content) => void;
}) {
  useLocale();
  const {
    server,
    controllers: { tree, inspector, session },
    nav,
  } = app;
  const ws = session.activeWs;
  if (!ws) return null;
  const agent = session.member ?? ws.agents[0];
  const state = server.pluginStates?.[ws.id];
  return (
    <>
      {tree.canUpgrade && (
        <Tool
          label={uiText("moveToProject")}
          icon="projectTree"
          disabled={!tree.upgradeEnabled}
          onClick={tree.openUpgrade}
        />
      )}
      {ws.pr && (
        <a
          className="icon-button"
          href={ws.pr.url}
          title={ws.pr.title}
          target="_blank"
          rel="noopener noreferrer"
        >
          PR
        </a>
      )}
      {plugin && (
        <Tool
          label={uiText("openParameter", { arg1: plugin.title })}
          icon="view"
          onClick={() => open(plugin)}
        />
      )}
      <PluginProbes state={state} send={server.sendPlugin} online={server.connected} />
      {ws.projectLink?.role === "worker" && (
        <Tool
          label={uiText("reportToLead")}
          icon="send"
          aria-pressed={!ws.projectLink.unreported}
          onClick={() => session.setReporting(ws.id, !!ws.projectLink?.unreported)}
        />
      )}
      {ws.task && (inspector.searchable || inspector.taskSearch) && (
        <Tool
          label={inspector.taskSearch ? uiText("revokeFileSearch") : uiText("allowFileSearch")}
          icon="search"
          aria-pressed={!!inspector.taskSearch || inspector.searchPromptOpen}
          onClick={inspector.toggleSearch}
        />
      )}
      <Tool
        label={uiText("sessionAgents")}
        data-yoke-agents-trigger=""
        aria-haspopup="dialog"
        aria-expanded={session.agentsOpen}
        onClick={() => toggleAgentPopover(nav)}
        icon={!agent ? "layers" : undefined}
      >
        {agent && <AgentGlyph agent={agent} size={15} />}
      </Tool>
    </>
  );
}

export function Conversation({
  app,
  owner,
  open,
}: {
  app: StudioProps;
  owner: string;
  open: (content: Content) => void;
}) {
  useLocale();
  const {
    server,
    controllers: { session, tree },
  } = app;
  const ws = server.workspaces.find((w) => w.id === owner);
  const active = session.activeWs === ws;
  const state = server.pluginStates?.[owner];
  const { connected } = server;
  const { ensureLatest } = session;
  useEffect(() => {
    if (ws) ensureLatest(ws);
  }, [ws, ensureLatest]);
  if (!ws) return <p className="panel-note">{uiText("sessionUnavailable")}</p>;
  const offline = !connected || session.missingDevice || session.device?.connected === false;
  return (
    <section className="conversation" aria-label={uiText("chat")}>
      {active && !ws.task && !offline && ws.archivedAt == null && (
        <FolderActivity
          workspaces={tree.workspaces}
          hostId={ws.hostId}
          cwd={ws.cwd}
          currentId={ws.id}
        />
      )}
      {ws.archivedAt != null && (
        <div className="yoke-archived-notice">
          {uiText("archived3") + " "}
          {formatRelative(ws.archivedAt)}
          {uiText("sendingAMessageRestoresIt")}
          <button
            type="button"
            className="text-button"
            onClick={() => session.unarchiveWorkspace(ws.id)}
          >
            {uiText("restore")}
          </button>
        </div>
      )}
      {active && ws.projectLink?.role === "lead" && (
        <div className="plugin-controls">
          <PluginApprovals state={state} send={server.sendPlugin} online={connected} />
          <PluginTriggers state={state} send={server.sendPlugin} online={connected} />
        </div>
      )}
      <TraceOpenContext.Provider value={(trace) => open({ kind: "trace", trace })}>
        <StreamView {...app} workspace={ws} />
      </TraceOpenContext.Provider>
      {active ? (
        <Composer {...app} />
      ) : (
        <button type="button" className="reply-here" onClick={() => session.openWorkspace(owner)}>
          {uiText("replyIn") + " "}
          {ws.name}
        </button>
      )}
    </section>
  );
}
