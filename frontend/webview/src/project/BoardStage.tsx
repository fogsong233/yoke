import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StudioProps } from "../studio/types";
import { FileOpenContext, parseFileRef } from "../chat/fileRef";
import { InlineMd, IssueRefContext, MdBlock, NoLinks, ProsePathContext } from "../chat/markdown";
import type { Route } from "../core/navigation";
import { formatRelative } from "../format";
import {
  areaCounts,
  compareObjectives,
  isBroken,
  layout,
  matches,
  openDecisions,
  progress,
  reach,
  relations,
  stage,
  type BoardFilter,
  type Relations,
} from "../project/board";
import {
  DEFAULT_ISSUE_FILTER,
  duplicateIds,
  isBrokenModule,
  isOpen,
  issueEntries,
  issueIdPattern,
  issueMatches,
  issueSummary,
  issuesByObjective,
  type IssueEntry,
  type IssueFilter,
} from "../project/issues";
import { IssueDetail, IssueList, IssueNav } from "../project/IssuesView";
import { NotesView, openInEditor, reachable, type BoardFile } from "../project/NotesView";
import { DetailSection, FilterChip } from "../project/parts";
import type { WorkspaceControllers } from "../core/controllers/useWorkspaceControllers";
import { primaryObjectiveId } from "../panels/scope";
import type {
  IssueModule,
  IssueModules,
  Objective,
  ObjectiveStatus,
  Project,
  TaskState,
} from "../state/useServer";
import { inVSCode } from "../vscode";
import { Icon } from "../ui/icons";

type Mode = "objectives" | "issues" | "notes";
type BoardProps = StudioProps & {
  projectId?: string;
  onRevealChat?: () => void;
  onRenameProject?: (project: Project) => void;
  onBindFolder?: (project: Project) => void;
  onCloseBoard?: () => void;
};
export interface SessionInfo {
  name: string;
  state: "working" | "idle" | "archived";
}

type Sessions = WorkspaceControllers["inspector"]["boardSessions"];

const objectiveStage = {
  blocked: "blocked",
  ready: "ready",
  "in progress": "inProgress",
  review: "review",
} as const;

const STATUS: Record<ObjectiveStatus, string> = {
  get active() {
    return uiText("active");
  },
  get later() {
    return uiText("later");
  },
  get done() {
    return uiText("done");
  },
  get dropped() {
    return uiText("dropped");
  },
};
const TASK_MARK: Record<TaskState, string> = {
  todo: "○",
  doing: "◐",
  review: "◎",
  done: "●",
  dropped: "⊘",
};
const statuses = Object.keys(STATUS) as ObjectiveStatus[];
const noIssues: IssueModules = [];

function boardDialogOpen(route: Route) {
  return !!(
    route.settings ||
    route.start ||
    route.create ||
    route.agents !== undefined ||
    document.querySelector(".yoke-root :is([role='dialog'], .dialog-overlay)")
  );
}

export function BoardStage(props: BoardProps) {
  const project = props.projectId
    ? props.server.projects.find((entry) => entry.id === props.projectId)
    : props.controllers.inspector.boardProject;
  return project ? <ProjectBoard key={project.id} {...props} project={project} /> : null;
}

function ProjectBoard({
  controllers: { inspector, session, composer, tree },
  server,
  nav,
  project,
  onRevealChat,
  onRenameProject,
  onBindFolder,
  onCloseBoard,
}: BoardProps & { project: Project }) {
  useLocale();
  const { boardSessions } = inspector;
  const { activeWs } = session;
  const boardIssues = server.issues[project.id] ?? noIssues;
  const boardObjective =
    activeWs?.projectLink?.projectId === project.id
      ? primaryObjectiveId(activeWs.id, project.objectives)
      : null;
  const boardAllowEditor =
    !project.taskProject &&
    (!server.managedCenter ||
      server.hosts.some((host) => host.id === project.hostId && host.connected));
  const boardLead =
    project.leadWorkspaceId && server.workspaces.some((ws) => ws.id === project.leadWorkspaceId)
      ? project.leadWorkspaceId
      : undefined;
  const closeBoard = onCloseBoard ?? inspector.closeBoard;
  const objectives = useMemo(
    () => project.objectives.filter((o): o is Objective => !isBroken(o)),
    [project.objectives],
  );
  const initial = objectives.find((o) => o.id === boardObjective);
  const [mode, setMode] = useState<Mode>("objectives");
  const [graph, setGraph] = useState(false);
  const [filter, setFilter] = useState<BoardFilter>(() => ({
    area: null,
    statuses: [...new Set<ObjectiveStatus>(["active", "later", initial?.status ?? "active"])],
    search: "",
    archive: !!initial?.archived,
  }));
  const [selected, setSelected] = useState(initial?.id);
  const [issueFilter, setIssueFilter] = useState<IssueFilter>(DEFAULT_ISSUE_FILTER);
  const [selectedIssue, setSelectedIssue] = useState<string>();
  const [file, setFile] = useState<BoardFile | null>(null);
  const fileFrom = useRef<Mode>("notes");
  const root = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opening = useRef({ sequence: 0 });
  const detailScroll = useRef<number | undefined>(undefined);

  const archivedCount = objectives.filter((o) => o.archived).length;
  const activeFilter = useMemo(
    () => (filter.archive && !archivedCount ? { ...filter, archive: false } : filter),
    [archivedCount, filter],
  );
  const shown = useMemo(
    () => objectives.filter((o) => matches(o, activeFilter)).sort(compareObjectives),
    [objectives, activeFilter],
  );
  const current = objectives.find((o) => o.id === selected);
  const related = useMemo(() => relations(objectives), [objectives]);
  const entries = useMemo(() => issueEntries(boardIssues), [boardIssues]);
  const modules = boardIssues.filter((m): m is IssueModule => !isBrokenModule(m));
  const shownIssues = entries.filter((e) => issueMatches(e, issueFilter));
  const issue = entries.find((e) => e.issue.id === selectedIssue);
  const linkedIssues = useMemo(() => issuesByObjective(entries), [entries]);
  const issuePattern = useMemo(() => issueIdPattern(entries.map((e) => e.issue.id)), [entries]);
  const duplicates = useMemo(() => duplicateIds(boardIssues), [boardIssues]);

  function choose(next: Mode) {
    opening.current.sequence++;
    fileFrom.current = "notes";
    setMode(next);
  }

  function openObjective(id: string) {
    choose("objectives");
    setSelected(id);
    const objective = objectives.find((o) => o.id === id);
    if (objective && !matches(objective, activeFilter)) {
      setFilter({
        area: null,
        statuses: [...new Set<ObjectiveStatus>([...filter.statuses, objective.status])],
        search: "",
        archive: !!objective.archived,
      });
    }
  }

  function openIssue(id: string) {
    choose("issues");
    setSelectedIssue(id);
    const entry = entries.find((e) => e.issue.id === id);
    if (entry && !issueMatches(entry, issueFilter)) {
      setIssueFilter({
        ...DEFAULT_ISSUE_FILTER,
        states: [...new Set([...DEFAULT_ISSUE_FILTER.states, entry.issue.state])],
      });
    }
  }

  const accept = useCallback((path: string) => reachable(path, project.root), [project.root]);
  const resolveFile = useCallback((path: string) => setFile((f) => f && { ...f, path }), []);
  const openRef = useCallback(
    (value: string) => {
      const ref = parseFileRef(value) ?? { path: value };
      const request = ++opening.current.sequence;
      const preview = (notice?: string) => {
        if (request !== opening.current.sequence) return;
        if (mode !== "notes") {
          fileFrom.current = mode;
          detailScroll.current = root.current?.querySelector(".bp-detail")?.scrollTop;
        }
        setFile({ ...ref, notice });
        setMode("notes");
      };
      if (!boardAllowEditor || !inVSCode()) return preview();
      void openInEditor(project.id, ref).then((why) => {
        if (why !== null)
          preview(why ? uiText("showFileAfterFailure", { reason: why }) : undefined);
      });
    },
    [boardAllowEditor, mode, project.id],
  );

  function closeFile() {
    setFile(null);
    choose(fileFrom.current);
  }

  useEffect(() => {
    const opener = document.activeElement;
    const tabs = opener?.closest(".canvas-tabs");
    const requests = opening.current;
    if (!tabs && !nav.route.devices && !boardDialogOpen(nav.route))
      root.current?.focus({ preventScroll: true });
    return () => {
      requests.sequence++;
      if (document.activeElement !== document.body || !(opener instanceof HTMLElement)) return;
      const selected = tabs?.querySelector<HTMLButtonElement>("[role=tab][aria-selected=true]");
      const target =
        selected && !opener.closest(".canvas-tab")?.contains(selected) ? selected : opener;
      target.focus({ preventScroll: true });
    };
  }, [nav]);

  useLayoutEffect(() => {
    const detail = root.current?.querySelector(".bp-detail");
    if (mode === "notes" || !detail || detailScroll.current === undefined) return;
    detail.scrollTop = detailScroll.current;
    detailScroll.current = undefined;
  }, [mode]);

  useEffect(() => {
    if (selected && !current) setSelected(undefined);
    if (selectedIssue && !issue) setSelectedIssue(undefined);
  }, [selected, current, selectedIssue, issue]);

  useEffect(() => {
    const target = [
      ...(main.current?.querySelectorAll<HTMLElement>("[data-objective]") ?? []),
    ].find((element) => element.dataset.objective === selected);
    if (mode === "objectives") target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [graph, selected, mode]);

  const onEscape = useRef<(event: KeyboardEvent) => void>(() => {});
  onEscape.current = (event) => {
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (boardDialogOpen(nav.route)) return;
    if (target?.closest("textarea, [contenteditable='true']")) return;
    if (!root.current?.contains(target) && target !== document.body) return;
    event.preventDefault();
    if (mode === "notes" && file) closeFile();
    else if (
      target === search.current &&
      mode !== "notes" &&
      (mode === "issues" ? issueFilter.search : filter.search)
    ) {
      if (mode === "issues") setIssueFilter((f) => ({ ...f, search: "" }));
      else setFilter((f) => ({ ...f, search: "" }));
    } else if (mode === "issues" && issue) setSelectedIssue(undefined);
    else if (mode === "objectives" && current) setSelected(undefined);
    else closeBoard();
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented)
        onEscape.current(event);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  const showIssues = mode === "issues";
  const hasDetail = showIssues ? !!issue : !!current;
  const openIssues = entries.filter(isOpen).length;
  return (
    <section
      ref={root}
      tabIndex={-1}
      className="yoke-board"
      aria-label={uiText("parameterBoard", { arg1: project.name })}
    >
      <header className="yoke-board-bar">
        <div role="group" aria-label={uiText("boardViews")} className="yoke-board-tabs">
          {(
            [
              ["objectives", uiText("objectives")],
              ["issues", `Issues${openIssues ? ` (${openIssues})` : ""}`],
              ["notes", uiText("notes")],
            ] as const
          ).map(([value, label]) => (
            <button key={value} aria-pressed={mode === value} onClick={() => choose(value)}>
              {label}
            </button>
          ))}
        </div>
        {mode !== "notes" && (
          <input
            ref={search}
            type="search"
            aria-label={showIssues ? uiText("searchIssues") : uiText("searchObjectives")}
            placeholder={showIssues ? uiText("searchIssues2") : uiText("searchObjectives2")}
            value={showIssues ? issueFilter.search : filter.search}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (showIssues) setIssueFilter((f) => ({ ...f, search: value }));
              else setFilter((f) => ({ ...f, search: value }));
            }}
          />
        )}
        {mode === "objectives" && (
          <div role="group" aria-label={uiText("objectiveLayout")} className="yoke-board-tabs">
            <button aria-pressed={!graph} onClick={() => setGraph(false)}>
              {uiText("list")}
            </button>
            <button aria-pressed={graph} onClick={() => setGraph(true)}>
              {uiText("graph")}
            </button>
          </div>
        )}
        {onBindFolder && project.archivedAt == null && (
          <button
            className="yoke-board-icon"
            aria-label={`${project.taskProject ? "Bind folder for" : "Manage folders for"} ${project.name}`}
            title={project.taskProject ? uiText("bindFolder") : uiText("projectFolders")}
            disabled={!server.connected}
            onClick={() => onBindFolder(project)}
          >
            <Icon name="folder" size={14} />
          </button>
        )}
        {onRenameProject && (
          <button
            className="yoke-board-icon"
            aria-label={uiText("renameParameter", { arg1: project.name })}
            title={uiText("renameParameter", { arg1: project.name })}
            onClick={() => onRenameProject(project)}
          >
            <Icon name="edit" size={14} />
          </button>
        )}
        {!onRevealChat && (
          <button
            className="yoke-board-icon"
            aria-label={uiText("closeBoard")}
            title={uiText("closeBoard")}
            onClick={closeBoard}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </header>
      <IssueRefContext.Provider
        value={issuePattern ? { pattern: issuePattern, open: openIssue } : null}
      >
        <FileOpenContext.Provider value={openRef}>
          <ProsePathContext.Provider value={accept}>
            {mode === "notes" ? (
              <NotesView
                editor={boardAllowEditor}
                project={project.id}
                file={file}
                onOpen={(path) => {
                  choose("notes");
                  setFile({ path });
                }}
                onRef={openRef}
                onResolve={resolveFile}
                onClose={closeFile}
              />
            ) : (
              <div className={`bp-body${hasDetail ? " has-detail" : ""}`}>
                {showIssues ? (
                  <IssueNav
                    modules={modules}
                    entries={entries}
                    filter={issueFilter}
                    onFilter={setIssueFilter}
                  />
                ) : (
                  <nav className="bp-nav" aria-label={uiText("objectiveFilters")}>
                    <div className="bp-areas">
                      {[
                        {
                          area: null,
                          count: objectives.filter((o) =>
                            matches(o, { ...activeFilter, area: null }),
                          ).length,
                        },
                        ...areaCounts(objectives, activeFilter),
                      ].map(({ area, count }) => (
                        <button
                          key={area ?? ""}
                          className={`bp-area${activeFilter.area === area ? " active" : ""}`}
                          aria-pressed={activeFilter.area === area}
                          onClick={() => setFilter((f) => ({ ...f, area }))}
                        >
                          <span className="bp-area-name">{area ?? uiText("allAreas")}</span>
                          <span className="bp-count">{count}</span>
                        </button>
                      ))}
                    </div>
                    <div className="bp-filters" role="group" aria-label={uiText("status")}>
                      {statuses.map((status) => (
                        <FilterChip
                          key={status}
                          label={STATUS[status]}
                          count={
                            objectives.filter((o) => !o.archived && o.status === status).length
                          }
                          pressed={!activeFilter.archive && activeFilter.statuses.includes(status)}
                          disabled={activeFilter.archive}
                          onClick={() =>
                            setFilter((f) => ({
                              ...f,
                              statuses: f.statuses.includes(status)
                                ? f.statuses.filter((s) => s !== status)
                                : [...f.statuses, status],
                            }))
                          }
                        />
                      ))}
                      {archivedCount > 0 && (
                        <FilterChip
                          label={uiText("archive")}
                          count={archivedCount}
                          pressed={activeFilter.archive}
                          onClick={() => {
                            setSelected(undefined);
                            setFilter((f) => ({ ...f, archive: !activeFilter.archive }));
                          }}
                        />
                      )}
                    </div>
                    <div className="yoke-board-actions">
                      <button
                        onClick={() =>
                          (project.archivedAt == null
                            ? tree.onArchiveProject
                            : tree.onRestoreProject)(project.id)
                        }
                      >
                        {project.archivedAt ? uiText("restoreProject") : uiText("archiveProject")}
                      </button>
                      <button onClick={() => tree.askDeleteProject(project.id)}>
                        {uiText("deleteProject")}
                      </button>
                    </div>
                  </nav>
                )}
                <div className="bp-main" ref={main}>
                  {showIssues ? (
                    <>
                      {boardIssues.filter(isBrokenModule).map((item) => (
                        <div key={item.id} className="bp-broken">
                          {item.id}
                          {uiText("toml") + " "}
                          {item.error}
                        </div>
                      ))}
                      {duplicates.map(({ id, modules }) => (
                        <div key={id} className="bp-broken">
                          {uiText("duplicateIssue") + " "}
                          {id} · {modules.join(", ")}
                        </div>
                      ))}
                      {shownIssues.length ? (
                        <IssueList
                          shown={shownIssues}
                          selected={selectedIssue ?? null}
                          grouped={issueFilter.module === null}
                          onSelect={setSelectedIssue}
                        />
                      ) : (
                        <div className="bp-empty">
                          {entries.length ? uiText("noMatchingIssues") : uiText("noIssuesYet")}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {!activeFilter.archive &&
                        project.objectives.filter(isBroken).map((item) => (
                          <div key={item.id} className="bp-broken">
                            {item.id}
                            {uiText("toml") + " "}
                            {item.error}
                          </div>
                        ))}
                      {!shown.length ? (
                        <div className="bp-empty">
                          {activeFilter.archive
                            ? uiText("noMatchingArchivedObjectives")
                            : objectives.length
                              ? uiText("noMatchingObjectives")
                              : uiText("noObjectivesYet")}
                        </div>
                      ) : graph && !activeFilter.archive ? (
                        <DependencyGraph
                          objectives={shown}
                          selected={current?.id}
                          onSelect={setSelected}
                        />
                      ) : (
                        shown.map((o) => (
                          <ObjectiveRow
                            key={o.id}
                            objective={o}
                            relation={related.get(o.id)!}
                            sessions={boardSessions}
                            issues={linkedIssues.get(o.id)}
                            selected={o.id === current?.id}
                            onSelect={() => setSelected(o.id)}
                          />
                        ))
                      )}
                    </>
                  )}
                </div>
                {showIssues
                  ? issue && (
                      <IssueDetail
                        key={issue.issue.id}
                        entry={issue}
                        objectives={objectives}
                        onSelectObjective={openObjective}
                        onClose={() => setSelectedIssue(undefined)}
                      />
                    )
                  : current && (
                      <ObjectiveDetail
                        key={current.id}
                        nav={nav}
                        objective={current}
                        objectives={objectives}
                        relation={related.get(current.id)!}
                        sessions={boardSessions}
                        issues={linkedIssues.get(current.id) ?? []}
                        onOpenSession={session.openWorkspace}
                        onOpenIssue={openIssue}
                        onSelect={openObjective}
                        onClose={() => setSelected(undefined)}
                        onAskLead={
                          boardLead
                            ? (id) => {
                                onRevealChat?.();
                                composer.askLead(id, boardLead);
                              }
                            : undefined
                        }
                      />
                    )}
              </div>
            )}
          </ProsePathContext.Provider>
        </FileOpenContext.Provider>
      </IssueRefContext.Provider>
    </section>
  );
}

function ObjectiveRow({
  objective: o,
  relation,
  sessions,
  issues,
  selected,
  onSelect,
}: {
  objective: Objective;
  relation: Relations;
  sessions: Sessions;
  issues?: IssueEntry[];
  selected: boolean;
  onSelect: () => void;
}) {
  const { done, total } = progress(o);
  const decisionCount = openDecisions(o);
  const issueCount = issues?.filter(isOpen).length ?? 0;
  const working = o.sessions.filter((id) => sessions.get(id)?.state === "working").length;
  const current = o.archived ? null : stage(o, relation);
  return (
    <button
      className="yoke-objective-row"
      data-objective={o.id}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="yoke-objective-meta">
        <span className="bp-id">{o.id}</span>
        <span>
          {STATUS[o.status]} · {done}/{total}
        </span>
      </span>
      <NoLinks>
        <span className="yoke-objective-title">
          <InlineMd>{o.title}</InlineMd>
        </span>
      </NoLinks>
      <span className="yoke-objective-state">
        {[
          current && uiText(objectiveStage[current]),
          o.priority !== "normal" && `${o.priority} priority`,
          decisionCount > 0 && `${decisionCount} to decide`,
          issueCount > 0 && `${issueCount} open issues`,
          working > 0 && `${working} working`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}

const NODE_W = 196;
const NODE_H = 64;
const GRAPH_X = 240;
const GRAPH_Y = 88;

function DependencyGraph({
  objectives,
  selected,
  onSelect,
}: {
  objectives: Objective[];
  selected?: string;
  onSelect: (id: string) => void;
}) {
  useLocale();
  const { columns, independent } = useMemo(() => layout(objectives), [objectives]);
  const rows = independent.length ? [...columns, independent] : columns;
  const nodes = rows.flatMap((col, i) =>
    col.map((objective, j) => ({ objective, x: 8 + i * GRAPH_X, y: 8 + j * GRAPH_Y })),
  );
  const positions = new Map(nodes.map((node) => [node.objective.id, node]));
  const [hover, setHover] = useState<string>();
  const lit = hover ?? selected;
  const up = useMemo(() => (lit ? reach(objectives, lit, "up") : undefined), [objectives, lit]);
  const down = useMemo(() => (lit ? reach(objectives, lit, "down") : undefined), [objectives, lit]);
  return (
    <div
      className="yoke-board-graph"
      role="group"
      aria-label={uiText("objectiveDependencies")}
      style={{
        width: rows.length * GRAPH_X - (GRAPH_X - NODE_W) + 16,
        height: Math.max(...rows.map((col) => col.length)) * GRAPH_Y - (GRAPH_Y - NODE_H) + 16,
      }}
    >
      <svg aria-hidden="true" className="yoke-graph-edges">
        {nodes.flatMap(({ objective, x, y }) =>
          objective.dependsOn.flatMap((id) => {
            const source = positions.get(id);
            if (!source) return [];
            const from = source.x + NODE_W;
            const yFrom = source.y + NODE_H / 2;
            const yTo = y + NODE_H / 2;
            const mid = (from + x) / 2;
            const highlighted =
              (up?.has(id) && (up.has(objective.id) || objective.id === lit)) ||
              (down?.has(objective.id) && (down.has(id) || id === lit));
            return (
              <path
                key={`${id}>${objective.id}`}
                data-dependency={`${id}>${objective.id}`}
                data-highlighted={!!highlighted}
                d={`M${from} ${yFrom} C${mid} ${yFrom} ${mid} ${yTo} ${x} ${yTo}`}
              />
            );
          }),
        )}
      </svg>
      {nodes.map(({ objective: o, x, y }) => {
        const { done, total } = progress(o);
        const hidden = o.dependsOn.filter((id) => !positions.has(id));
        return (
          <button
            key={o.id}
            className="yoke-graph-node"
            data-objective={o.id}
            aria-pressed={selected === o.id}
            data-related={!!(o.id === lit || up?.has(o.id) || down?.has(o.id))}
            style={{ left: x, top: y, width: NODE_W, height: NODE_H }}
            title={
              hidden.length
                ? uiText("parameterDependenciesOutsideViewParameter", {
                    arg1: o.title,
                    arg2: hidden.join(", "),
                  })
                : o.title
            }
            onFocus={() => setHover(o.id)}
            onBlur={() => setHover(undefined)}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") setHover(o.id);
            }}
            onPointerLeave={() => setHover(undefined)}
            onClick={() => onSelect(o.id)}
          >
            <span className="bp-id">{o.id}</span>
            <NoLinks>
              <span className="yoke-objective-title">
                <InlineMd>{o.title}</InlineMd>
              </span>
            </NoLinks>
            <span className="yoke-objective-meta">
              {done}/{total} · {STATUS[o.status]}
              {hidden.length ? uiText("parameterHidden", { arg1: hidden.length }) : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ObjectiveDetail({
  nav,
  objective: o,
  objectives,
  relation,
  sessions,
  issues,
  onOpenSession,
  onOpenIssue,
  onSelect,
  onClose,
  onAskLead,
}: {
  nav: StudioProps["nav"];
  objective: Objective;
  objectives: Objective[];
  relation: Relations;
  sessions: Sessions;
  issues: IssueEntry[];
  onOpenSession: (id: string) => void;
  onOpenIssue: (id: string) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
  onAskLead?: (id: string) => void;
}) {
  useLocale();
  const { done, total } = progress(o);
  const open = o.decisions.filter((d) => !d.outcome);
  const settled = o.decisions.filter((d) => d.outcome);
  const openIssues = issues.filter(isOpen);
  const dropped = o.status === "dropped" && !o.goal && !o.tasks.length && !o.dependsOn.length;
  const detail = useRef<HTMLElement>(null);
  useEffect(() => {
    if (
      document.activeElement === document.body &&
      !nav.route.devices &&
      !boardDialogOpen(nav.route)
    )
      detail.current?.focus({ preventScroll: true });
  }, [nav]);
  const session = (id: string) => {
    const s = sessions.get(id);
    return (
      s && (
        <button
          key={id}
          className="bp-session"
          data-state={s.state}
          onClick={() => onOpenSession(id)}
          title={`${s.name} · ${s.state}`}
        >
          <span aria-hidden="true" />
          {s.name}
        </button>
      )
    );
  };
  const objectiveLink = (id: string) => {
    const target = objectives.find((x) => x.id === id);
    return target ? (
      <button
        key={id}
        className="bp-ref"
        title={target.goal || target.reason}
        onClick={() => onSelect(id)}
      >
        <NoLinks>
          <InlineMd>{target.title}</InlineMd>
        </NoLinks>
      </button>
    ) : (
      <span key={id} className="bp-ref missing">
        {id}
      </span>
    );
  };
  return (
    <aside className="bp-detail" aria-label={o.title} ref={detail} tabIndex={-1}>
      <div className="bp-detail-head">
        <span className="bp-id">{o.id}</span>
        <button
          className="yoke-board-icon"
          aria-label={uiText("closeDetails")}
          title={uiText("closeDetails")}
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <h2 className="bp-detail-title">
        <InlineMd>{o.title}</InlineMd>
      </h2>
      <div className="bp-meta">
        {STATUS[o.status]}
        {o.archived && uiText("archived")} · {o.priority}
        {" " + uiText("priorityUpdated")} {formatRelative(o.updatedAt)}
      </div>
      {o.reason && (
        <p>
          <InlineMd>{o.reason}</InlineMd>
        </p>
      )}
      {o.goal && (
        <p>
          <InlineMd>{o.goal}</InlineMd>
        </p>
      )}
      {!dropped && o.dependsOn.length > 0 && (
        <DetailSection title={uiText("dependsOn")}>
          <div className="bp-refs">{o.dependsOn.map(objectiveLink)}</div>
        </DetailSection>
      )}
      {!!relation.unblocks.length && (
        <DetailSection title={uiText("neededBy")}>
          <div className="bp-refs">{relation.unblocks.map(objectiveLink)}</div>
        </DetailSection>
      )}
      {o.context && (
        <DetailSection title={uiText("whereItStands")}>
          <BoardMarkdown text={o.context} />
          {o.contextWritten !== undefined && (
            <p className="bp-updated">
              {uiText("written") + " "}
              {formatRelative(o.contextWritten)}
              {o.contextCommit && uiText("atParameter", { arg1: o.contextCommit })}
            </p>
          )}
        </DetailSection>
      )}
      {!dropped && (
        <DetailSection
          title={
            total ? uiText("tasksParameterParameter", { arg1: done, arg2: total }) : uiText("tasks")
          }
        >
          {o.tasks.length ? (
            <ul className="bp-tasks">
              {o.tasks.map((task) => (
                <li key={task.id}>
                  <span className="bp-task-mark" title={task.state}>
                    {TASK_MARK[task.state]}
                  </span>
                  <span>
                    <InlineMd>{task.text}</InlineMd>
                  </span>
                  {task.session && session(task.session)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="bp-none">{uiText("noTasksYet")}</p>
          )}
        </DetailSection>
      )}
      {open.length > 0 && (
        <DetailSection title={uiText("toDecideParameter", { arg1: open.length })}>
          <ul className="bp-decisions">
            {open.map((d) => (
              <li key={d.id}>
                <InlineMd>{d.question}</InlineMd>
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
      {settled.length > 0 && (
        <DetailSection title={uiText("settled")}>
          <ul className="bp-decisions">
            {settled.map((d) => (
              <li key={d.id}>
                <InlineMd>{d.question}</InlineMd>
                <div className="bp-outcome">
                  <InlineMd>{d.outcome ?? ""}</InlineMd>
                </div>
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
      {issues.length > 0 && (
        <DetailSection title={uiText("issuesParameterOpen", { arg1: openIssues.length })}>
          <ul className="bi-linked">
            {openIssues.map(({ issue }) => (
              <li key={issue.id}>
                <button className="bi-ref" onClick={() => onOpenIssue(issue.id)}>
                  <span className="bp-id">{issue.id}</span>
                  <NoLinks>
                    <InlineMd>{issueSummary(issue.text)}</InlineMd>
                  </NoLinks>
                </button>
              </li>
            ))}
          </ul>
          {issues.length > openIssues.length && (
            <p className="bp-none">
              {issues.length - openIssues.length}
              {" " + uiText("accepted")}
            </p>
          )}
        </DetailSection>
      )}
      {o.sessions.some((id) => sessions.has(id)) && (
        <DetailSection title={uiText("sessions")}>
          <div className="bp-refs">{o.sessions.map(session)}</div>
        </DetailSection>
      )}
      {o.notes && (
        <DetailSection title={uiText("notes")}>
          <BoardMarkdown text={o.notes} />
        </DetailSection>
      )}
      {onAskLead && (
        <button className="yoke-board-ask" onClick={() => onAskLead(o.id)}>
          {uiText("askLead")}
        </button>
      )}
    </aside>
  );
}

function BoardMarkdown({ text }: { text: string }) {
  return (
    <div className="message-content bp-md">
      <MdBlock>{text}</MdBlock>
    </div>
  );
}
