import { t as uiText } from "../i18n/runtime";
import type { Project, Workspace } from "../state/useServer";
import { isAgentActive } from "../workspace/agents";

export function isTemporary(ws: Workspace) {
  return !!ws.task && !ws.projectLink;
}

export interface Collection {
  key: string;
  name: string;
  project?: Project;
  temporary: boolean;
  sessions: Workspace[];
  archived: Workspace[];
  running: boolean;
  lastActive: number;
}

export function catalog(
  workspaces: Workspace[],
  projects: Project[] = [],
  temporaryName = uiText("temporaryChats"),
) {
  const byProject = new Map(projects.map((project) => [project.id, project]));
  const groups = new Map<string, Collection>();
  const activity = (w: Workspace) => w.lastMessageAt ?? w.createdAt;
  for (const ws of [...workspaces].sort((a, b) => activity(b) - activity(a))) {
    const projectId = ws.projectLink?.projectId;
    const project = projectId ? byProject.get(projectId) : undefined;
    const temporary = isTemporary(ws);
    const key = JSON.stringify(
      projectId ? ["project", projectId] : temporary ? ["chats"] : ["folder", ws.hostId, ws.cwd],
    );
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        project,
        name:
          project?.name ??
          (temporary
            ? temporaryName
            : ws.cwd.split(/[\\/]/).filter(Boolean).at(-1) || ws.project || ws.name),
        temporary,
        sessions: [],
        archived: [],
        running: false,
        lastActive: activity(ws),
      };
      groups.set(key, group);
    }
    if (ws.archivedAt != null) group.archived.push(ws);
    else {
      group.sessions.push(ws);
      group.running ||= ws.agents.some(isAgentActive);
    }
  }
  return [...groups.values()];
}

export function sections(groups: Collection[], pinned: string[], recent: string[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  const matches = new Map(
    groups.filter((g) => g.name.toLocaleLowerCase().includes(query)).map((g) => [g.key, g]),
  );
  function take(keys: string[]) {
    return keys.flatMap((key) => {
      const group = matches.get(key);
      matches.delete(key);
      return group ? [group] : [];
    });
  }
  const pins = take(pinned);
  const latest = take(recent.slice(0, 5));
  const sorted = [...matches.values()].sort((a, b) => a.name.localeCompare(b.name));
  return [
    { title: uiText("pinned"), groups: pins },
    { title: uiText("recent"), groups: latest },
    {
      title: query ? uiText("results") : uiText("allProjects"),
      groups: sorted.filter((g) => g.sessions.length && g.project?.archivedAt == null),
    },
    {
      title: uiText("archived3"),
      groups: [...matches.values()].filter(
        (g) => !g.sessions.length || g.project?.archivedAt != null,
      ),
    },
  ].filter((s) => s.groups.length);
}
