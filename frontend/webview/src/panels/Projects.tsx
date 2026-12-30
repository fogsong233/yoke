import { sections, type Collection } from "../core/catalog";
import { routeHash } from "../core/navigation";
import { t as uiText, useLocale } from "../i18n";
import type { Project } from "../state/useServer";
import type { useProjects } from "../studio/useProjects";
import { Icon } from "../ui/icons";
import { Tool } from "../ui/Tool";
import "./trees.css";

export function Projects({
  projects,
  query,
  open,
  start,
  board,
  connected,
}: {
  projects: ReturnType<typeof useProjects>;
  query?: string;
  open: (group: Collection) => void;
  start: (project: Project) => void;
  board: (id: string) => void;
  connected: boolean;
}) {
  useLocale();
  const { groups, active, pinned, recent, pin, destination } = projects;
  const lists = sections(groups, pinned, recent, query ?? "");

  function row(group: Collection) {
    const { name, project, key } = group;
    const current = active?.key === key;
    const marked = pinned.includes(key);
    const target = destination(group);
    const session = current ? group.sessions.find((ws) => ws.id === target) : undefined;
    function openTab() {
      window.open(routeHash({ workspace: target }), "_blank", "noopener,noreferrer");
    }
    return (
      <div key={key} className="project-row" data-current={current}>
        <button
          className="index-link"
          type="button"
          aria-label={name}
          aria-current={current || undefined}
          title={project?.root || group.sessions[0]?.cwd || name}
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey) openTab();
            else open(group);
          }}
          onAuxClick={(event) => {
            if (event.button === 1) openTab();
          }}
        >
          <Icon name={project ? "repo" : group.temporary ? "chat" : "folder"} size={15} />
          <span className="clip">{name}</span>
          {group.running && <span className="live-dot" aria-label={uiText("working")} />}
          {session?.git?.branch && (
            <span className="project-branch">
              <Icon name="branch" size={12} />
              <span className="clip">{session.git.branch}</span>
            </span>
          )}
        </button>
        <div className="project-actions">
          {project && (
            <>
              <Tool
                icon="board"
                label={uiText("parameterBoard2", { arg1: project.name })}
                onClick={() => board(project.id)}
              />
              {project.archivedAt == null && (
                <Tool
                  icon="plus"
                  label={uiText("newConversationInParameter", { arg1: project.name })}
                  disabled={!connected}
                  onClick={() => start(project)}
                />
              )}
            </>
          )}
          <Tool
            label={uiText(marked ? "unpinParameter" : "pinProject", { arg1: name })}
            icon="pin"
            aria-pressed={marked}
            onClick={() => pin(key)}
          />
          <Tool
            label={uiText("openProjectTab", { arg1: name })}
            icon="external"
            onClick={openTab}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="project-list" data-panel-scroll="">
      {lists.map((list) => (
        <div key={list.title}>
          {(list.title === uiText("pinned") ||
            list.title === uiText("archived3") ||
            groups.length > 8) && <h3>{list.title}</h3>}
          {list.groups.map(row)}
        </div>
      ))}
      {!lists.length && <p className="panel-note">{uiText("noMatchingProjects")}</p>}
    </div>
  );
}
