import type { ThemeProps } from "../../appearance";
import { WbIcon } from "./icons";

export type SidebarView = "workspaces" | "search" | "hosts";

export const viewLabels: Record<SidebarView, string> = {
  workspaces: "Workspaces",
  search: "Search",
  hosts: "Hosts",
};

export function ActivityBar({
  server,
  controllers: { session, inspector, tree },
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
  const unread = server.workspaces.reduce(
    (sum, w) => sum + (w.id === session.activeWsId ? 0 : (w.unread ?? 0)),
    0,
  );
  const item = (id: SidebarView) => (
    <button
      type="button"
      className="wb-activity-button"
      aria-label={viewLabels[id]}
      aria-keyshortcuts={id === "search" ? "Control+Shift+F Meta+Shift+F" : undefined}
      aria-pressed={view === id && primaryOpen}
      title={viewLabels[id]}
      onClick={() => onView(id)}
    >
      <WbIcon name={id} size={20} />
      {id === "workspaces" && unread > 0 && (
        <span className="wb-activity-badge" aria-label={`${unread} unread messages`}>
          {unread}
        </span>
      )}
    </button>
  );
  return (
    <nav className="wb-activity" aria-label="Activity Bar">
      <div className="wb-activity-group">
        {item("workspaces")}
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
          aria-label="Replay rendering demo"
          title="Replay rendering demo"
          disabled={!server.initialized}
          onClick={tree.onReplayDemo}
        >
          <WbIcon name="play" size={20} />
        </button>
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
