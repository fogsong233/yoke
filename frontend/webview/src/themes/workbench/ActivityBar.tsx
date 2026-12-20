import type { ThemeProps } from "../../appearance";
import { WbIcon } from "./icons";

export type SidebarView = "projects" | "conversations" | "search" | "hosts";

export const viewLabels: Record<SidebarView, string> = {
  projects: "Projects",
  conversations: "Conversations",
  search: "Search",
  hosts: "Hosts",
};

export function ActivityBar({
  server,
  controllers: { session, inspector },
  view,
  primaryOpen,
  onView,
  onToggleBoard,
  openSettings,
}: ThemeProps & {
  view: SidebarView;
  primaryOpen: boolean;
  onView: (view: SidebarView) => void;
  onToggleBoard: () => void;
}) {
  const projectIds = new Set(server.projects.map((project) => project.id));
  const unread = { projects: 0, conversations: 0 };
  for (const workspace of server.workspaces) {
    if (workspace.id === session.activeWsId) continue;
    const inProject = workspace.projectLink && projectIds.has(workspace.projectLink.projectId);
    unread[inProject ? "projects" : "conversations"] += workspace.unread ?? 0;
  }
  function item(id: SidebarView) {
    const count = id === "projects" || id === "conversations" ? unread[id] : 0;
    return (
      <button
        type="button"
        className="wb-activity-button"
        aria-label={viewLabels[id]}
        aria-description={count ? `${count} unread messages` : undefined}
        aria-keyshortcuts={id === "search" ? "Control+Shift+F Meta+Shift+F" : undefined}
        aria-pressed={view === id && primaryOpen}
        title={viewLabels[id]}
        onClick={() => onView(id)}
      >
        <WbIcon name={id === "conversations" ? "chat" : id} size={20} />
        {count > 0 && (
          <span className="wb-activity-badge" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
    );
  }
  return (
    <nav className="wb-activity" aria-label="Activity Bar">
      <div className="wb-activity-group">
        {item("projects")}
        {item("conversations")}
        {item("search")}
        <button
          type="button"
          className="wb-activity-button"
          aria-label="Project Board"
          aria-pressed={!!inspector.boardProjectId}
          title="Project Board"
          disabled={!server.projects.length}
          onClick={onToggleBoard}
        >
          <WbIcon name="board" size={20} />
        </button>
        {item("hosts")}
      </div>
      <div className="wb-activity-group">
        <button
          type="button"
          className="wb-activity-button"
          aria-label="Settings"
          title="Settings"
          onClick={openSettings}
        >
          <WbIcon name="settings" size={20} />
        </button>
      </div>
    </nav>
  );
}
