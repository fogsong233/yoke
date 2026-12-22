import type { ThemeProps } from "../../appearance";
import { copyText } from "../../chat/clipboard";
import { formatRelative } from "../../format";
import { workCount } from "../../panels/SessionTasks";
import { AgentGlyph } from "../../workspace/avatar";
import { FolderActivity } from "../../workspace/FolderActivity";
import { AgentPopover, toggleAgentPopover } from "./AgentPopover";
import { EditorTabs } from "./EditorTabs";
import { WbIcon } from "./icons";
import type { EditorTabsModel } from "./useEditorTabs";

export function StageHeader({
  tabs,
  tasksOpen,
  onToggleTasks,
  pluginTools,
  onOpenView,
  ...props
}: ThemeProps & {
  tabs: EditorTabsModel;
  tasksOpen: boolean;
  onToggleTasks: () => void;
  pluginTools?: React.ReactNode;
  onOpenView?: () => void;
}) {
  const { controllers, nav, server } = props;
  const { session, inspector, tree, notify } = controllers;
  const ws = session.activeWs;
  const project = inspector.boardProject ?? session.activeProject;
  if (!ws && !project && !tabs.entries.length) return null;

  const boardOpen = !!nav.route.board;
  const agents = ws?.agents ?? [];
  const agent = session.member ?? agents[0];
  const taskCount = ws ? workCount([ws]) : 0;
  const deviceOffline =
    !server.connected || session.missingDevice || session.device?.connected === false;
  const git = ws?.task ? null : ws?.git;
  const pr = ws?.task ? null : ws?.pr;
  const reports = ws?.projectLink?.role === "worker" && !ws.projectLink.unreported;
  const prState = pr?.state === "open" && pr.draft ? "draft" : pr?.state;

  return (
    <>
      <header className="wb-stage-header">
        <div className="wb-editor-strip">
          <EditorTabs tabs={tabs} connected={server.connected} hosts={server.hosts} />
          {ws && (
            <div className="wb-editor-actions">
              {pluginTools}
              {onOpenView && project && (
                <nav className="wb-view-tools" aria-label="Workspace tools">
                  <button
                    type="button"
                    className="wb-head-action"
                    aria-label="Board"
                    title="Board"
                    onClick={() => tabs.openBoard(project.id)}
                  >
                    <WbIcon name="board" size={15} />
                  </button>
                  {(["files", "changes"] as const).map((panel) => (
                    <button
                      type="button"
                      key={panel}
                      className="wb-head-action"
                      aria-label={panel === "files" ? "Files" : "Changes"}
                      title={panel === "files" ? "Files" : "Changes"}
                      aria-pressed={!tasksOpen && inspector.openPanel === panel}
                      onClick={() => {
                        if (tasksOpen) {
                          inspector.selectPanel(panel);
                          onToggleTasks();
                        } else inspector.togglePanel(panel);
                      }}
                    >
                      <WbIcon name={panel} size={15} />
                    </button>
                  ))}
                  <button
                    type="button"
                    className="wb-head-action"
                    aria-label="Open view"
                    title="Open view"
                    onClick={onOpenView}
                  >
                    <WbIcon name="view" size={15} />
                  </button>
                </nav>
              )}
              {git?.branch && (
                <button
                  type="button"
                  className="wb-head-action wb-branch"
                  aria-label={`Git changes for ${git.branch}`}
                  aria-pressed={
                    !tasksOpen && !inspector.devicesOpen && inspector.openPanel === "changes"
                  }
                  title={`${git.branch} · ${git.dirty} changed · ${git.ahead} ahead · ${git.behind} behind`}
                  onClick={() => {
                    if (tasksOpen) {
                      inspector.selectPanel("changes");
                      onToggleTasks();
                    } else inspector.togglePanel("changes");
                  }}
                >
                  <WbIcon name="branch" size={13} />
                  <span className="wb-stream-clip">
                    {git.branch}
                    {git.dirty ? "*" : ""}
                  </span>
                </button>
              )}
              {pr && (
                <a
                  className="wb-head-action wb-pr"
                  data-state={prState}
                  href={pr.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Pull request #${pr.number}`}
                  title={`${pr.title} (${prState ?? ""}${pr.checks ? `, checks ${pr.checks}` : ""})`}
                >
                  <WbIcon name="pr" size={13} /> <span className="wb-pr-number">#{pr.number}</span>
                </a>
              )}
              {ws.projectLink?.role === "worker" && (
                <button
                  type="button"
                  className="wb-head-action wb-report"
                  aria-label="Report to lead"
                  aria-pressed={reports}
                  title={reports ? "Turn off reporting to the lead" : "Report updates to the lead"}
                  onClick={() => session.setReporting(ws.id, !reports)}
                >
                  <span className="wb-report-dot" aria-hidden="true">
                    {reports ? "●" : "○"}
                  </span>{" "}
                  Report
                </button>
              )}
              <button
                type="button"
                className="wb-head-action wb-head-agents"
                aria-label="Session agents"
                aria-haspopup="dialog"
                aria-expanded={session.agentsOpen && !boardOpen}
                title="Session agents and models"
                data-wb-agents-trigger=""
                onClick={() => toggleAgentPopover(nav)}
              >
                {agent && <AgentGlyph agent={agent} size={14} />}
                <span className="wb-stream-clip">
                  {agents.length === 1 ? agent?.name : `${agents.length} agents`}
                </span>
                {taskCount > 0 && <span className="wb-task-count">({taskCount})</span>}
              </button>
              <button
                type="button"
                className="wb-head-action wb-head-tasks"
                aria-label="Tasks"
                aria-pressed={tasksOpen}
                title={taskCount ? `Tasks (${taskCount})` : "Tasks"}
                onClick={onToggleTasks}
              >
                <WbIcon name="tasks" size={14} />
              </button>
            </div>
          )}
        </div>
        <div className="wb-breadcrumbs" hidden={!ws && !project}>
          <div className="wb-crumb-path">
            {project && <span className="wb-stream-clip">{project.name}</span>}
            {project && (ws?.cwd || ws?.task) && <span aria-hidden="true">›</span>}
            {ws?.cwd && !ws.task && (
              <button
                type="button"
                className="wb-crumb-copy wb-stream-clip"
                title="Copy working directory"
                onClick={() =>
                  void copyText(ws.cwd).then((ok) =>
                    notify(ok ? "Path copied" : "Could not copy the path"),
                  )
                }
              >
                {ws.cwd}
              </button>
            )}
            {ws?.task && (
              <button
                type="button"
                className="wb-crumb-device wb-stream-clip"
                aria-label={`Devices · ${session.deviceName ?? ws.hostId}`}
                aria-haspopup="dialog"
                title="Browse devices"
                onClick={() => inspector.setDevices(true)}
              >
                <WbIcon name="hosts" size={12} /> {session.deviceName ?? ws.hostId}
                {deviceOffline && " · offline"}
              </button>
            )}
            {!ws?.task &&
              (session.device?.type === "remote" || deviceOffline) &&
              session.deviceName && (
                <span className="wb-crumb-host wb-stream-clip">
                  · {session.deviceName}
                  {deviceOffline && " offline"}
                </span>
              )}
          </div>
          {ws && (
            <div className="wb-crumb-actions">
              {!boardOpen && (
                <button
                  type="button"
                  className="wb-crumb-compact"
                  aria-label="My messages"
                  title="My messages"
                  aria-pressed={session.showingSent}
                  onClick={() => session.setShowingSent(!session.showingSent)}
                >
                  <WbIcon name="chat" size={12} /> <span>My messages</span>
                </button>
              )}
              {ws.task && (inspector.searchable || inspector.taskSearch) && (
                <button
                  type="button"
                  className="wb-crumb-compact wb-crumb-search"
                  aria-label={inspector.taskSearch ? "Revoke file search" : "Allow file search"}
                  title={inspector.taskSearch ? "Revoke file search" : "Allow file search"}
                  aria-pressed={!!inspector.taskSearch || inspector.searchPromptOpen}
                  onClick={inspector.toggleSearch}
                >
                  <WbIcon name="search" size={12} />
                  <span>{inspector.taskSearch ? "Revoke file search" : "Allow file search"}</span>
                </button>
              )}
              {tree.canUpgrade && (
                <button
                  type="button"
                  aria-label="Upgrade to project"
                  title="Upgrade to project"
                  disabled={!tree.upgradeEnabled}
                  onClick={tree.openUpgrade}
                >
                  Upgrade<span className="wb-upgrade-detail">to project</span>
                </button>
              )}
              {session.canArchive && (
                <button
                  type="button"
                  className="wb-crumb-compact"
                  aria-label="Archive"
                  title="Archive"
                  disabled={session.isAnyRunning}
                  onClick={() => session.archiveWorkspace(ws.id)}
                >
                  <WbIcon name="archive" size={12} /> <span>Archive</span>
                </button>
              )}
            </div>
          )}
        </div>
        {ws?.archivedAt != null && (
          <div className="wb-archived-notice">
            <span>
              Archived {formatRelative(ws.archivedAt)}
              {session.archiveAfterDays > 0 && ` · idle for over ${session.archiveAfterDays} days`}.
              Sending a message restores it.
            </span>
            <button
              type="button"
              className="wb-head-action"
              onClick={() => session.unarchiveWorkspace(ws.id)}
            >
              Restore
            </button>
          </div>
        )}
        {ws && server.connected && !deviceOffline && !ws.task && ws.archivedAt == null && (
          <FolderActivity
            workspaces={server.workspaces}
            hostId={ws.hostId}
            cwd={ws.cwd}
            currentId={ws.id}
          />
        )}
      </header>
      <AgentPopover {...props} />
    </>
  );
}
