import { PluginProbes } from "../plugin/PluginView";
import { copyText } from "../chat/clipboard";
import { formatRelative } from "../format";
import { workCount } from "../panels/SessionTasks";
import { ShellIcon } from "./icons";
import { toggleAgentPopover } from "./AgentPopover";
import { AgentGlyph } from "../workspace/avatar";
import { isTemporary } from "./openConversations";
import type { ShellProps } from "./types";

export function ChatHeader({
  onNavigation,
  onShowStage,
  onBoard,
  onPlugin,
  pluginTitle,
  onTasks,
  props,
}: {
  onNavigation: () => void;
  onShowStage?: () => void;
  onBoard?: () => void;
  onPlugin?: () => void;
  pluginTitle: string;
  onTasks?: () => void;
  props: ShellProps;
}) {
  const {
    server,
    nav,
    controllers: { session, tree, inspector, notify },
  } = props;
  const {
    activeWs: ws,
    activeProject,
    deviceName,
    missingDevice,
    device,
    agentsOpen,
    member,
  } = session;
  const offline = !server.connected || missingDevice || device?.connected === false;
  const temporary = !!ws && isTemporary(ws);
  const agent = member ?? ws?.agents[0];
  const state = ws && server.pluginStates?.[ws.id];
  const reports = ws?.projectLink?.role === "worker" && !ws.projectLink.unreported;
  const count = ws ? workCount([ws]) : 0;
  const scope = temporary
    ? "Chats"
    : (activeProject?.name ?? (ws ? ws.project || "Workspaces" : undefined));
  return (
    <>
      <header className="chat-pane-header">
        <button
          type="button"
          className="shell-icon shell-mobile"
          aria-label="Open navigation"
          title="Open navigation"
          onClick={onNavigation}
        >
          <ShellIcon name="menu" />
        </button>
        <div className="chat-breadcrumbs">
          {scope && (
            <>
              <span className="chat-crumb-scope" title={scope}>
                {scope}
              </span>
              <span aria-hidden="true">/</span>
            </>
          )}
          <button
            type="button"
            className="chat-crumb-title"
            title={ws?.cwd || ws?.name}
            onClick={
              ws?.cwd && !ws.task
                ? () =>
                    void copyText(ws.cwd).then((ok) =>
                      notify(ok ? "Path copied" : "Could not copy the path"),
                    )
                : undefined
            }
            disabled={!ws?.cwd || !!ws.task}
          >
            {ws?.name ?? "Yoke"}
          </button>
          {ws && (
            <span
              className="chat-crumb-meta"
              title={[ws.git?.branch, deviceName, offline && "Offline"].filter(Boolean).join(" · ")}
            >
              {[ws.git?.branch, deviceName, offline && "Offline"].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        <div className="chat-header-actions">
          {tree.canUpgrade && (
            <button
              className="shell-action"
              type="button"
              disabled={!tree.upgradeEnabled}
              onClick={tree.openUpgrade}
            >
              Move to project
            </button>
          )}
          {!temporary && (
            <>
              {onBoard && (
                <button
                  type="button"
                  className="shell-action chat-stage-chip"
                  title="Open board in stage"
                  onClick={onBoard}
                >
                  <ShellIcon name="board" size={14} /> <span>Board</span>
                </button>
              )}
              {onPlugin && (
                <button
                  type="button"
                  className="shell-action chat-stage-chip"
                  title={`Open ${pluginTitle} in stage`}
                  aria-label={`Open ${pluginTitle} in stage`}
                  onClick={onPlugin}
                >
                  <ShellIcon name="view" size={14} /> <span>{pluginTitle}</span>
                </button>
              )}
              {onTasks && (
                <button
                  type="button"
                  className="shell-icon chat-stage-chip"
                  aria-label="Tasks"
                  title={count ? `Tasks (${count})` : "Tasks"}
                  onClick={onTasks}
                >
                  <ShellIcon name="tasks" size={14} />
                </button>
              )}
            </>
          )}
          {ws?.pr && (
            <a
              className="shell-action chat-pr"
              href={ws.pr.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Pull request #${ws.pr.number}`}
              title={`${ws.pr.title} · ${ws.pr.state}`}
            >
              <ShellIcon name="pr" size={14} />
              <span>#{ws.pr.number}</span>
            </a>
          )}
          <PluginProbes state={state} send={server.sendPlugin} online={server.connected} />
          {ws?.projectLink?.role === "worker" && (
            <button
              className="shell-action"
              type="button"
              aria-pressed={reports}
              aria-label="Report to lead"
              title="Report to lead"
              onClick={() => session.setReporting(ws.id, !reports)}
            >
              Report
            </button>
          )}
          {ws && (
            <button
              type="button"
              className="shell-icon"
              aria-label="Session agents"
              title="Session agents"
              data-yoke-agents-trigger=""
              aria-haspopup="dialog"
              aria-expanded={agentsOpen}
              onClick={() => toggleAgentPopover(nav)}
            >
              {agent ? (
                <AgentGlyph agent={agent} size={15} />
              ) : (
                <ShellIcon name="layers" size={14} />
              )}
            </button>
          )}
          {ws && (
            <button
              type="button"
              className="shell-icon chat-sent"
              aria-label="My messages"
              title="My messages"
              aria-pressed={session.showingSent}
              onClick={() => session.setShowingSent(!session.showingSent)}
            >
              <ShellIcon name="chat" size={14} />
            </button>
          )}
          {ws?.task && (inspector.searchable || inspector.taskSearch) && (
            <button
              type="button"
              className="shell-icon chat-search"
              aria-label={inspector.taskSearch ? "Revoke file search" : "Allow file search"}
              title={inspector.taskSearch ? "Revoke file search" : "Allow file search"}
              aria-pressed={!!inspector.taskSearch || inspector.searchPromptOpen}
              onClick={inspector.toggleSearch}
            >
              <ShellIcon name="search" size={14} />
            </button>
          )}
          {onShowStage && (
            <button type="button" className="shell-action shell-mobile" onClick={onShowStage}>
              <ShellIcon name="external" size={14} /> Stage
            </button>
          )}
        </div>
      </header>
      {ws?.archivedAt != null && (
        <div className="yoke-archived-notice">
          <span>Archived {formatRelative(ws.archivedAt)}. Sending a message restores it.</span>
          <button
            type="button"
            className="shell-action"
            onClick={() => session.unarchiveWorkspace(ws.id)}
          >
            Restore
          </button>
        </div>
      )}
    </>
  );
}
