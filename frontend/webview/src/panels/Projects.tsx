import { t as uiText, useLocale } from "../i18n";
import { useState } from "react";
import { sections, type Collection } from "../core/catalog";
import { Icon } from "../ui/icons";
import { Tool } from "../ui/Tool";
import type { useProjects } from "../studio/useProjects";
import type { Project } from "../state/useServer";

export function Projects({
  projects,
  back,
  open,
  create,
  start,
  board,
  connected,
}: {
  projects: ReturnType<typeof useProjects>;
  back: () => void;
  open: (group: Collection) => void;
  create: () => void;
  start: (project: Project) => void;
  board: (id: string) => void;
  connected: boolean;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  const { groups, active, pinned, recent, pin } = projects;
  const lists = sections(groups, pinned, recent, query);
  return (
    <section className="dock-panel" aria-label={uiText("projectIndex")}>
      <div className="dock-heading">
        <Tool label={uiText("backToPanels")} icon="back" onClick={back} />
        <strong>{uiText("projects")}</strong>
        <small>{groups.length}</small>
        <span className="spacer" />
        <Tool label={uiText("newProject")} icon="plus" disabled={!connected} onClick={create} />
      </div>
      <input
        className="dock-query"
        type="search"
        placeholder={uiText("searchProjects")}
        aria-label={uiText("searchProjects")}
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            back();
          }
        }}
      />
      <div className="dock-scroll">
        {lists.map((list) => (
          <section className="project-list" key={list.title}>
            <h3>{list.title}</h3>
            {list.groups.map((g) => {
              const project = g.project;
              const marked = pinned.includes(g.key);
              return (
                <div className="project-row" data-current={active === g} key={g.key}>
                  <button
                    className="index-link"
                    type="button"
                    title={project?.root || g.sessions[0]?.cwd || g.name}
                    onClick={() => open(g)}
                  >
                    <Icon name={project ? "open" : g.temporary ? "chat" : "folder"} />
                    <span className="clip">{g.name}</span>
                    {g.running && <span className="live-dot" aria-label={uiText("working")} />}
                  </button>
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
                    label={`${marked ? "Unpin" : "Pin"} ${g.name}`}
                    icon="pin"
                    aria-pressed={marked}
                    onClick={() => pin(g.key)}
                  />
                </div>
              );
            })}
          </section>
        ))}
        {!lists.length && <p className="panel-note">{uiText("noMatchingProjects")}</p>}
      </div>
    </section>
  );
}
