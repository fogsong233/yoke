import { z } from "zod";
import type { PanelTool, PanelToolset } from "agent-team-wire/protocol/panel-tools";
import { ENTRY_KINDS, type EntryKind } from "../workspace/history-entries";
import type { Project } from "./project";
import {
  LIMITS,
  OBJECTIVE_STATUSES,
  PRIORITIES,
  TASK_STATES,
  type ObjectiveStatus,
  type Priority,
  type TaskState,
} from "./objectives";
import { EVIDENCE, ISSUE_STATES, ISSUE_TEXT_LIMIT, type Evidence, type IssueState } from "./issues";
import type { GroupPatch, IssueFilter, IssuePatch } from "./issue-board";

// Tools the panel gives its agents, served in-process by each backend's
// session (setPanelTools: MCP for Claude and agy, dynamic tools and MCP
// for Codex, custom tools for Cursor). A project's lead
// runs sessions, keeps the objectives and talks to other projects' leads; a
// worker session it started reports back to it.

export interface StartSessionArgs {
  hostId?: string;
  title: string;
  cwd: string;
  task: string;
  model?: string;
  effort?: string;
  objectiveId?: string;
  taskId?: string;
  isolated?: boolean;
}

// Fields to set on an objective; given lists replace the old ones.
export interface ObjectivePatch {
  id: string;
  title?: string;
  goal?: string;
  status?: ObjectiveStatus;
  priority?: Priority;
  reason?: string;
  context?: string;
  dependsOn?: string[];
  notes?: string;
}

// A task's text and state, or a decision's question and outcome ("" reopens);
// remove deletes the item.
export interface ItemPatch {
  text?: string;
  state?: TaskState;
  outcome?: string;
  remove?: boolean;
}

// What a worker's finish_task also writes: its objective's new context.
export interface FinishPatch {
  context?: string;
  objectiveId?: string;
}

// What the tools do, implemented by the ProjectManager. Errors are thrown
// and reach the model as the tool's error result.
export { PANEL_ACTIONS } from "./panel-actions";

export interface HistorySearch {
  query?: string;
  regex?: string;
  in?: EntryKind[];
  tool?: string;
  call?: string;
  folder?: string;
  session?: string;
  message?: string;
  since?: number;
  until?: number;
  level?: "main" | "subagents";
  caseSensitive?: boolean;
  project?: string;
  limit: number;
  offset: number;
  lines?: number;
  context?: number;
}

export interface PanelApi {
  projectStatus(projectId: string): Promise<string>;
  startSession(projectId: string, args: StartSessionArgs): string | Promise<string>;
  readSession(
    projectId: string,
    sessionId: string,
    count: number,
    around?: string,
    tools?: boolean,
    start?: boolean,
  ): Promise<string>;
  searchHistory(projectId: string, search: HistorySearch): Promise<string>;
  readEntry(
    projectId: string,
    entry: number,
    from: number,
    count: number,
    fromChar: number,
  ): Promise<string>;
  queryHistory(projectId: string, query: string, project?: string): Promise<string>;
  messageSession(
    projectId: string,
    sessionId: string,
    text: string,
    delivery?: "queue" | "steer",
  ): string;
  stopSession(projectId: string, sessionId: string): string;
  archiveSession(projectId: string, sessionId: string): string;
  listObjectives(
    projectId: string,
    filter: { area?: string; status?: string; archived?: boolean },
  ): string;
  readObjective(projectId: string, id: string): Promise<string>;
  // sessionId: the worker session that made the call, if one did.
  writeObjective(projectId: string, patch: ObjectivePatch, sessionId?: string): Promise<string>;
  addItems(projectId: string, objectiveId: string, tasks: string[], decisions: string[]): string;
  updateItem(
    projectId: string,
    objectiveId: string,
    itemId: string,
    patch: ItemPatch,
    sessionId?: string,
  ): string;
  deleteObjective(projectId: string, id: string): string;
  listIssues(projectId: string, filter: IssueFilter): string;
  readIssue(
    projectId: string,
    target: { id?: string; module?: string; group?: string },
  ): Promise<string>;
  // sessionId: the worker session that made the call, if one did.
  writeIssues(projectId: string, patches: IssuePatch[], sessionId?: string): Promise<string>;
  writeIssueGroup(projectId: string, patch: GroupPatch): string;
  closeIssues(projectId: string, ids: string[], fixedBy: string): string;
  listProjects(projectId: string): string;
  messageProject(projectId: string, targetId: string, text: string): string;
  workerReport(
    workspaceId: string,
    text: string,
    final: boolean,
    finish?: FinishPatch,
  ): Promise<string>;
  currentTask(workspaceId: string, objectiveId?: string): Promise<string>;
  // Throws when the session no longer reports to the lead: its write tools
  // may outlive the switch in a running turn.
  checkReporting(workspaceId: string): void;
}

const run = (fn: () => string | Promise<string>) => new Promise<string>((ok) => ok(fn()));

export function sendFileTool(
  send: (sessionId: string, path: string) => Promise<string>,
): PanelTool {
  const input = z.strictObject({
    session_id: z
      .string()
      .min(1)
      .max(4096)
      .describe("Recipient session ID or 'lead' for your own project lead"),
    path: z.string().min(1).max(4096).describe("Source file relative to your workspace"),
  });
  return {
    name: "send_file",
    description:
      "Copy one file to a reporting peer's inbox, even across devices. Returns relative path, bytes and SHA-256 without starting a turn.",
    shape: input.shape,
    subagentRefusal: "Only the session's own agent can send files.",
    async handler(args) {
      const { session_id, path } = input.parse(args);
      return send(session_id, path);
    },
  };
}

export function setWorkingDirTool(setDir: (path: string) => Promise<string>): PanelTool {
  const input = z.strictObject({
    path: z
      .string()
      .min(1)
      .max(4096)
      .describe("Absolute or workspace-relative directory/worktree path on this device"),
  });
  return {
    name: "set_working_dir",
    description:
      "Change the working directory for Files, Changes, Branch and project_status without restarting the conversation.",
    shape: input.shape,
    subagentRefusal: "Only the session's own agent can change its working directory.",
    async handler(args) {
      const { path } = input.parse(args);
      return setDir(path);
    },
  };
}

export function listDeviceDirTool(
  list: (hostId: string, path?: string) => Promise<string>,
): PanelTool {
  const input = z.strictObject({
    host_id: z
      .string()
      .min(1)
      .max(4096)
      .describe("Online device ID from project_status (or 'local')"),
    path: z
      .string()
      .max(4096)
      .optional()
      .describe(
        "Directory path on that device, e.g. '~/', 'D:\\\\projects', '/storage/emulated/0/Download' (defaults to '~/')",
      ),
  });
  return {
    name: "list_device_dir",
    description:
      "List device files and folders. Verify paths before start_session or fetch_device_file.",
    shape: input.shape,
    subagentRefusal: "Only the session's own agent can inspect device directories.",
    async handler(args) {
      const { host_id, path } = input.parse(args);
      return list(host_id, path);
    },
  };
}

export function fetchDeviceFileTool(
  fetchFile: (hostId: string, path: string) => Promise<string>,
): PanelTool {
  const input = z.strictObject({
    host_id: z
      .string()
      .min(1)
      .max(4096)
      .describe("Source device ID from project_status (or 'local')"),
    path: z
      .string()
      .min(1)
      .max(4096)
      .describe(
        "Full path to the source file on that device (or ~/... relative to that device's home)",
      ),
  });
  return {
    name: "fetch_device_file",
    description:
      "Copy one file to your inbox via P2P/TURN with automatic Center relay fallback and SHA-256 verification. Locate it with list_device_dir first.",
    shape: input.shape,
    subagentRefusal: "Only the session's own agent can transfer files from another device.",
    async handler(args) {
      const { host_id, path } = input.parse(args);
      return fetchFile(host_id, path);
    },
  };
}

// UTC unless the time says otherwise, as the history prints them.
function time(name: string, value: string): number {
  const t = Date.parse(/T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(value) ? `${value}Z` : value);
  if (Number.isNaN(t)) throw new Error(`${name}: not a date or time: ${value}`);
  return t;
}

// What the history tools reach, the lead's and its workers' alike.
const HISTORY =
  "When past work is mentioned, search_history finds it across recorded sessions. Follow hits with read_entry or read_session.";
const VERIFY = "Check dated contexts and issues against current code before acting.";
const TASK_RECALL =
  "Call current_task when unsure of the assignment or decisions, including after compaction.";
const LIVE = [
  "Keep only current work, next steps and unresolved decisions on the board and in notes. Rewrite context in a few lines. Omit chronology, PR logs and facts available in code, git or CI. Session history preserves discussion. Record decisions affecting code in the repository too. Delete what is obsolete. Remember that done work goes with its objective, which the lead deletes. Keep only title and reason for dropped objectives.",
  "Track known defects with write_issues.",
  VERIFY,
].join(" ");

function role(project: Project, role: string) {
  return `You are ${role} of the project "${project.name}" (repository ${project.root}).`;
}

// How the panel's agents talk to the user.
const LANGUAGE =
  "Write to the user in 简体中文. Keep code, identifiers and commit messages in English. Write deliverables in the language requested by the user, defaulting to 简体中文.";

export function leadToolset(
  api: PanelApi,
  project: Project,
  notesDir: string,
  models: string[],
): PanelToolset {
  const id = project.id;
  return {
    instructions: [
      role(project, "the lead agent"),
      LANGUAGE,
      "Discuss priorities with the user using the board and sessions. Start workers only at the user's request. Give each a self-contained task and objective. For a discussion, specify the topic and require explicit user approval to begin work.",
      "Tell the user which session to open. Workers decide independently and ask the user there. Never answer for the user, relay, chase, poll or request reports. Message workers only at user request, to pass outside information or to retry as below. Never message, stop or archive user-created or reporting-disabled sessions marked in project_status.",
      "[From session …] reports completion or plan-changing progress. Surface progress only if plans change. Completion moves tasks to review. Trust the report unless unclear or risky, then inspect read_session or changes. Tell the user of gaps to resolve directly with the worker. Mark verified tasks done or cancelled ones dropped, delete finished objectives and summarize in one sentence. For replacements, check the board keeps nothing about the old one.",
      "[From the panel, about session …] gives a failure or the last reply without finish_task. Act if needed. Direct user questions back to that session in one sentence. Retry a failed turn at most once, then notify the user. The panel resumes restart interruptions automatically. If notified of a second interruption, tell the worker to continue. Workers the user contacted or stopped are theirs. Archive a worker before removing or reusing its worktree.",
      "Record user decisions, including incidental ones. Keep one objective per effort (area/name), its goal, context, dependencies for the board view, priority, tasks and decisions. Use later for deferred work, dropped with reason for cancellations. One-line tasks progress todo → doing → review → done. Set decision outcomes and remove irrelevant items. Workers update plans and final context. Consult the board or session without duplicating their progress.",
      LIVE,
      `Use file tools for lasting designs and plans in Markdown under ${notesDir}.`,
      "Use list_projects and message_project to contact other leads asynchronously.",
      HISTORY,
    ].join("\n\n"),
    tools: [
      projectStatusTool(api, id),
      {
        name: "start_session",
        description: `Start a worker in an existing cwd with task as first message. On this project's device use the repository or a worktree, reused only if clean, its branch merged or pushed and sessions idle or archived (project_status). Archive idle sessions before git -C <worktree> switch -c <branch> origin/main. Add worktrees only if all taken, max four unless requested. Verify remote absolute cwd via list_device_dir. Use it and fetch_device_file directly for file tasks. Models: ${models.join(", ")}.`,
        shape: {
          title: z.string(),
          cwd: z.string(),
          host_id: z
            .string()
            .optional()
            .describe("Device ID from project_status (default is this project's device)"),
          task: z.string(),
          model: z
            .string()
            .optional()
            .describe(`Default ${models[0]}; override for task fit or user request`),
          effort: z.string().optional().describe("Supported effort, default as configured"),
          objective_id: z.string().optional(),
          task_id: z.string().optional().describe("Doing now, review when it finishes"),
          isolated: z
            .boolean()
            .optional()
            .describe(
              "One task only. Worker sees its tasks via current_task and can only report_progress or finish_task. You maintain objective context.",
            ),
        },
        handler: (a) =>
          run(() =>
            api.startSession(id, {
              title: String(a.title),
              cwd: String(a.cwd),
              ...(typeof a.host_id === "string" && { hostId: a.host_id }),
              task: String(a.task),
              ...(typeof a.model === "string" && { model: a.model }),
              ...(typeof a.effort === "string" && a.effort && { effort: a.effort }),
              ...(typeof a.objective_id === "string" && { objectiveId: a.objective_id }),
              ...(typeof a.task_id === "string" && { taskId: a.task_id }),
              ...(a.isolated === true && { isolated: true }),
            }),
          ),
      },
      ...historyTools(api, id),
      {
        name: "message_session",
        description:
          "Message a worker only as instructed. Replies arrive as reports or panel notices.",
        shape: {
          session_id: z.string(),
          message: z.string(),
          delivery: z
            .enum(["queue", "steer"])
            .optional()
            .describe(
              "queue waits or uses native steering. steer redirects immediately while retaining context.",
            ),
        },
        handler: (a) =>
          run(() =>
            api.messageSession(
              id,
              String(a.session_id),
              String(a.message),
              a.delivery === "steer" ? "steer" : "queue",
            ),
          ),
      },
      {
        name: "stop_session",
        description: "Stop a worker's turn and drop your messages queued for it.",
        shape: { session_id: z.string() },
        handler: (a) => run(() => api.stopSession(id, String(a.session_id))),
      },
      {
        name: "archive_session",
        description: "Archive an idle worker; a new message restores it.",
        shape: { session_id: z.string() },
        handler: (a) => run(() => api.archiveSession(id, String(a.session_id))),
      },
      ...boardTools(api, id),
      ...issueTools(api, id),
      {
        name: "delete_objective",
        description:
          "Delete completed, duplicate or mistaken objectives, unlink dependencies and issues, return text. Drop cancelled work instead.",
        shape: { id: z.string() },
        handler: (a) => run(() => api.deleteObjective(id, String(a.id))),
      },
      {
        name: "list_projects",
        description: "The other projects and whether their lead is busy.",
        shape: {},
        handler: () => run(() => api.listProjects(id)),
      },
      {
        name: "message_project",
        description: "Message another project's lead; an answer comes later as a message.",
        shape: { project_id: z.string(), message: z.string() },
        handler: (a) => run(() => api.messageProject(id, String(a.project_id), String(a.message))),
      },
    ],
  };
}

function projectStatusTool(api: PanelApi, id: string): PanelTool {
  return {
    name: "project_status",
    description: "Worktrees, workers, active objectives, issues and board/notes sizes.",
    shape: {},
    handler: () => run(() => api.projectStatus(id)),
  };
}

const PROJECT_SCOPE = z
  .string()
  .optional()
  .describe('Another project\'s sessions, by name or id; "*" every session there is');

// Reading the project's sessions and history, the lead's and its workers'
// alike: nothing here acts on another session.
function historyTools(api: PanelApi, id: string): PanelTool[] {
  return [
    {
      name: "read_session",
      description:
        "Any live or archived session. Read latest, earliest (start) or around a message ID. tools includes calls by entry.",
      shape: {
        session_id: z.string(),
        last: z.number().int().min(1).max(50).optional().describe("How many (6)"),
        start: z.boolean().optional(),
        around: z.string().optional(),
        tools: z.boolean().optional(),
      },
      handler: (a) =>
        run(() =>
          api.readSession(
            id,
            String(a.session_id),
            Number(a.last ?? 6),
            typeof a.around === "string" ? a.around : undefined,
            a.tools === true,
            a.start === true,
          ),
        ),
    },
    {
      name: "search_history",
      description:
        "Search recorded sessions newest first. Returns matching lines and read_entry/read_session IDs. No pattern lists entries.",
      shape: {
        query: z
          .string()
          .optional()
          .describe('Words all in the entry, any case; "a phrase" keeps its spaces'),
        regex: z
          .string()
          .optional()
          .describe("JavaScript, any case unless case_sensitive; ^ and $ at lines"),
        in: z
          .array(z.enum(ENTRY_KINDS as [EntryKind, ...EntryKind[]]))
          .optional()
          .describe("Default said; with tool, tool_call and tool_output; with call, tool_output"),
        tool: z.string().optional().describe("Bash, Edit, …, or an MCP tool's own name"),
        call: z.string().optional().describe("Outputs of calls holding this text"),
        folder: z.string().optional(),
        session: z.string().optional(),
        message: z.string().optional().describe("A message id in that session"),
        since: z.string().optional().describe("ISO, UTC unless it says"),
        until: z.string().optional(),
        level: z.enum(["main", "subagents"]).optional(),
        lines: z.number().int().min(1).max(50).optional().describe("Per hit (3)"),
        context: z.number().int().min(0).max(20).optional().describe("Around each line (0)"),
        case_sensitive: z.boolean().optional(),
        project: PROJECT_SCOPE,
        limit: z.number().int().min(1).max(100).optional().describe("(20)"),
        offset: z.number().int().min(0).optional(),
      },
      handler: (a) =>
        run(() =>
          api.searchHistory(id, {
            ...(typeof a.query === "string" && { query: a.query }),
            ...(typeof a.regex === "string" && { regex: a.regex }),
            ...(Array.isArray(a.in) && a.in.length > 0 && { in: a.in as EntryKind[] }),
            ...(typeof a.tool === "string" && { tool: a.tool }),
            ...(typeof a.call === "string" && { call: a.call }),
            ...(typeof a.folder === "string" && { folder: a.folder }),
            ...(typeof a.session === "string" && { session: a.session }),
            ...(typeof a.message === "string" && { message: a.message }),
            ...(typeof a.since === "string" && { since: time("since", a.since) }),
            ...(typeof a.until === "string" && { until: time("until", a.until) }),
            ...((a.level === "main" || a.level === "subagents") && { level: a.level }),
            ...(typeof a.lines === "number" && { lines: a.lines }),
            ...(typeof a.context === "number" && { context: a.context }),
            caseSensitive: a.case_sensitive === true,
            ...(typeof a.project === "string" && { project: a.project }),
            limit: Number(a.limit ?? 20),
            offset: Number(a.offset ?? 0),
          }),
        ),
    },
    {
      name: "read_entry",
      description: "Full entry or line range. Resume truncated lines with from_char.",
      shape: {
        entry: z.number().int(),
        from_line: z.number().int().min(1).optional(),
        lines: z.number().int().min(1).max(2000).optional().describe("(200)"),
        from_char: z.number().int().min(0).optional(),
      },
      handler: (a) =>
        run(() =>
          api.readEntry(
            id,
            Number(a.entry),
            Number(a.from_line ?? 1),
            Number(a.lines ?? 200),
            Number(a.from_char ?? 0),
          ),
        ),
    },
    {
      name: "query_history",
      description: [
        "One read-only SQLite query on search_history sessions, max 200 rows.",
        "Tables: sessions(id, name, cwd, project, role, created_at, last_active, archived_at); entries(id, session, message, ts, kind, role, tool, depth, lines, call, duration_ms, text), call being a tool_output's tool_call id; messages(session, id, seq, ts, kind, status, hash, body JSON).",
        "entries_fts indexes entries.text trigrams, rowid=entries.id. Use instr below 3 characters. regexp(pattern,text) and iregexp use JS syntax. Epoch ms.",
      ].join(" "),
      shape: { sql: z.string(), project: PROJECT_SCOPE },
      handler: (a) =>
        run(() =>
          api.queryHistory(
            id,
            String(a.sql),
            typeof a.project === "string" ? a.project : undefined,
          ),
        ),
    },
  ];
}

// The board's tools, the lead's and its workers' alike. A worker passes its
// session: an objective it creates names it, a task it takes up is its.
function boardTools(api: PanelApi, id: string, sessionId?: string): PanelTool[] {
  return [
    {
      name: "list_objectives",
      description:
        "Board by area with status, priority, progress, decisions and blockers. archived reads the old archive, cleared via delete_objective.",
      shape: {
        area: z.string().optional(),
        status: z.enum(OBJECTIVE_STATUSES).optional(),
        archived: z.boolean().optional(),
      },
      handler: (a) =>
        run(() =>
          api.listObjectives(id, {
            ...(typeof a.area === "string" && { area: a.area }),
            ...(typeof a.status === "string" && { status: a.status }),
            ...(a.archived === true && { archived: true }),
          }),
        ),
    },
    {
      name: "read_objective",
      description: "One objective in full.",
      shape: { id: z.string() },
      handler: (a) => run(() => api.readObjective(id, String(a.id))),
    },
    {
      name: "write_objective",
      description:
        'Create with title and goal or patch supplied fields. "" clears. Dropping retains only title and reason.',
      shape: {
        id: z.string().describe("area/name"),
        title: z.string().optional(),
        goal: z.string().optional().describe("A sentence or two"),
        status: z.enum(OBJECTIVE_STATUSES).optional().describe("Done work is deleted instead"),
        priority: z.enum(PRIORITIES).optional(),
        reason: z
          .string()
          .optional()
          .describe("For the status or priority; a new one without it clears it"),
        context: z.string().optional().describe(`Where it stands now (≤${LIMITS.context})`),
        depends_on: z.array(z.string()).optional().describe("The whole list"),
        notes: z.string().optional().describe(`Links to design docs (≤${LIMITS.notes})`),
      },
      handler: (a) =>
        run(() =>
          api.writeObjective(
            id,
            {
              id: String(a.id),
              ...(typeof a.title === "string" && { title: a.title }),
              ...(typeof a.goal === "string" && { goal: a.goal }),
              ...(typeof a.status === "string" && { status: a.status as ObjectiveStatus }),
              ...(typeof a.priority === "string" && { priority: a.priority as Priority }),
              ...(typeof a.reason === "string" && { reason: a.reason }),
              ...(typeof a.context === "string" && { context: a.context }),
              ...(Array.isArray(a.depends_on) && { dependsOn: a.depends_on.map(String) }),
              ...(typeof a.notes === "string" && { notes: a.notes }),
            },
            sessionId,
          ),
        ),
    },
    {
      name: "add_items",
      description: "Add tasks and decisions (questions) to an objective.",
      shape: {
        objective_id: z.string(),
        tasks: z.array(z.string()).optional().describe(`One line each (≤${LIMITS.task})`),
        decisions: z.array(z.string()).optional().describe(`≤${LIMITS.decision}`),
      },
      handler: (a) =>
        run(() =>
          api.addItems(
            id,
            String(a.objective_id),
            Array.isArray(a.tasks) ? a.tasks.map(String) : [],
            Array.isArray(a.decisions) ? a.decisions.map(String) : [],
          ),
        ),
    },
    {
      name: "update_item",
      description:
        'Edit task text/state or decision text/outcome ("" reopens). Remove obsolete items.',
      shape: {
        objective_id: z.string(),
        item_id: z.string().describe("t1… or d1…"),
        text: z.string().optional(),
        state: z.enum(TASK_STATES).optional(),
        outcome: z.string().optional().describe(`≤${LIMITS.decision}`),
        remove: z.boolean().optional(),
      },
      handler: (a) =>
        run(() =>
          api.updateItem(
            id,
            String(a.objective_id),
            String(a.item_id),
            {
              ...(typeof a.text === "string" && { text: a.text }),
              ...(typeof a.state === "string" && { state: a.state as TaskState }),
              ...(typeof a.outcome === "string" && { outcome: a.outcome }),
              ...(a.remove === true && { remove: true }),
            },
            sessionId,
          ),
        ),
    },
  ];
}

const ISSUE_FIELDS = {
  id: z.string().optional().describe("Left out, a new one gets the next MM-DD#N"),
  module: z.string().optional().describe("Required for a new one; another moves it"),
  group: z.string().optional().describe('"" ungroups'),
  state: z.enum(ISSUE_STATES).optional(),
  evidence: z
    .enum([...EVIDENCE, ""])
    .optional()
    .describe('"" clears'),
  tags: z.array(z.string()).optional().describe("The whole list"),
  text: z
    .string()
    .optional()
    .describe(`What goes wrong, how common, where, how to fix (≤${ISSUE_TEXT_LIMIT})`),
  objectives: z.array(z.string()).optional().describe("The whole list"),
};

// The issues' tools, the lead's and its workers' alike; a worker passes its
// session, whose folder's commit dates what it writes.
function issueTools(api: PanelApi, id: string, sessionId?: string): PanelTool[] {
  return [
    {
      name: "list_issues",
      description: "Open and to-decide issues (unless states) by module and group, one line each.",
      shape: {
        module: z.string().optional(),
        states: z.array(z.enum(ISSUE_STATES)).optional(),
        evidence: z.array(z.enum(EVIDENCE)).optional(),
        tag: z.string().optional(),
        objective: z.string().optional(),
        query: z.string().optional().describe("Words in the id or text"),
      },
      handler: (a) =>
        run(() =>
          api.listIssues(id, {
            ...(typeof a.module === "string" && { module: a.module }),
            ...(Array.isArray(a.states) && { states: a.states as IssueState[] }),
            ...(Array.isArray(a.evidence) && { evidence: a.evidence as Evidence[] }),
            ...(typeof a.tag === "string" && { tag: a.tag }),
            ...(typeof a.objective === "string" && { objective: a.objective }),
            ...(typeof a.query === "string" && { query: a.query }),
          }),
        ),
    },
    {
      name: "read_issue",
      description: "An issue in full, or a module or group with its issues.",
      shape: {
        id: z.string().optional(),
        module: z.string().optional(),
        group: z.string().optional(),
      },
      handler: (a) =>
        run(() =>
          api.readIssue(id, {
            ...(typeof a.id === "string" && { id: a.id }),
            ...(typeof a.module === "string" && { module: a.module }),
            ...(typeof a.group === "string" && { group: a.group }),
          }),
        ),
    },
    {
      name: "write_issues",
      description: [
        "Atomically create or patch supplied fields. One file per module. Group defects sharing one fix.",
        "States include open, decision (user decides if defect), accepted (wait for a real user hit). Evidence R scripted repro, V probe, H code reading, S still present on retest, C unverified agent report. Confirm and upgrade H/C before fixing. Add a regression test.",
      ].join(" "),
      shape: { issues: z.array(z.object(ISSUE_FIELDS).strict()) },
      handler: (a) =>
        run(() =>
          api.writeIssues(
            id,
            (Array.isArray(a.issues) ? a.issues : []).map((x: Record<string, unknown>) => ({
              // An empty id or module is one not given.
              ...(typeof x.id === "string" && x.id && { id: x.id }),
              ...(typeof x.module === "string" && x.module && { module: x.module }),
              ...(typeof x.group === "string" && { group: x.group }),
              ...(typeof x.state === "string" && { state: x.state as IssueState }),
              ...(typeof x.evidence === "string" && { evidence: x.evidence as Evidence | "" }),
              ...(Array.isArray(x.tags) && { tags: x.tags.map(String) }),
              ...(typeof x.text === "string" && { text: x.text }),
              ...(Array.isArray(x.objectives) && { objectives: x.objectives.map(String) }),
            })),
            sessionId,
          ),
        ),
    },
    {
      name: "write_issue_group",
      description:
        "Patch module (omit group) or group. Title required on creation. Notes and objectives apply to all issues. Remove only if empty.",
      shape: {
        module: z.string(),
        group: z.string().optional(),
        title: z.string().optional(),
        notes: z.string().optional(),
        objectives: z.array(z.string()).optional().describe("The whole list"),
        remove: z.boolean().optional(),
      },
      handler: (a) =>
        run(() =>
          api.writeIssueGroup(id, {
            module: String(a.module),
            ...(typeof a.group === "string" && a.group && { group: a.group }),
            ...(typeof a.title === "string" && { title: a.title }),
            ...(typeof a.notes === "string" && { notes: a.notes }),
            ...(Array.isArray(a.objectives) && { objectives: a.objectives.map(String) }),
            ...(a.remove === true && { remove: true }),
          }),
        ),
    },
    {
      name: "close_issues",
      description: "Delete issues when obsolete or their fix is merged. Returns issue text.",
      shape: {
        ids: z.array(z.string()),
        fixed_by: z.string().describe("The PR or commit, or why they no longer hold"),
      },
      handler: (a) =>
        run(() =>
          api.closeIssues(
            id,
            Array.isArray(a.ids) ? a.ids.map(String) : [],
            typeof a.fixed_by === "string" ? a.fixed_by : "",
          ),
        ),
    },
  ];
}

const REPORT_REFUSAL =
  "Only the session's own agent reports to the project's lead. Put this in your final reply instead: it goes to the agent that started you.";

// The project's view a worker gets beside its task: the board, the issues,
// the notes and the history.
function projectView(notesDir: string): string[] {
  return [
    "Lead-assigned tasks already show doing. Set newly claimed tasks to doing. Update the board only for plan changes, new or obsolete tasks, user decisions and effects on other work. finish_task saves your context and moves doing tasks to review. First remove obsolete items (your own tasks stay).",
    "When your work replaces something, search its names. Remove obsolete references from docs, AGENTS.md, skills, scripts, comments, tasks, issues, notes and objectives (name those in finish_task: the lead deletes them). Preserve still-valid material.",
    LIVE,
    TASK_RECALL,
    `Project notes are Markdown under ${notesDir}. Check related sessions with project_status and read_session before asking the user.`,
    HISTORY,
  ];
}

// What an isolated worker is told instead.
const OWN_TASK =
  "Use only this task, conversation and repository. The board, notes, issues, history and other sessions are not yours to look at via tools or files. finish_task moves your tasks to review. Remove obsolete references to replaced work from docs, AGENTS.md, skills, scripts and comments.";

// A worker's tools; an isolated one, kept to its own task, gets only those
// that report to the lead and recall the task. One that does not report
// only reads the project.
export function workerToolset(
  api: PanelApi,
  workspaceId: string,
  project: Project,
  notesDir: string,
  isolated = false,
  unreported = false,
): PanelToolset {
  if (unreported) return ownSessionToolset(api, project, notesDir);
  return {
    workerReporting: true,
    instructions: [
      role(project, "a session"),
      LANGUAGE,
      "The lead coordinates work. Decide what you can. Ask the user directly here for their decisions and stop. A discussion task authorizes discussion only until the user requests work.",
      "Call finish_task once on completion or cancellation. Summarize changes, branch, commits, PR, remaining work, replacements and cleanup, including any user changes to the assignment. Use report_progress only for findings, scope or plan changes affecting the lead before completion.",
      "Messages marked [From the project lead] or [From the panel] identify their sender. Others are from the user. After completion, answer lead questions normally. Replies reach the lead when you stop. Use report_progress for immediate answers during background work or scheduled wake-ups. Finish new lead assignments with finish_task. Report later user work only if it invalidates the last report.",
      ...(isolated ? [OWN_TASK, TASK_RECALL] : projectView(notesDir)),
    ].join("\n\n"),
    tools: [
      ...reportTools(api, workspaceId, isolated),
      ...(isolated
        ? []
        : [
            ...[
              ...boardTools(api, project.id, workspaceId).filter(
                (t) => t.name !== "read_objective",
              ),
              ...issueTools(api, project.id, workspaceId),
            ].map((t) => (READS.has(t.name) ? t : whileReporting(api, workspaceId, t))),
            projectStatusTool(api, project.id),
            ...historyTools(api, project.id),
          ]),
    ],
  };
}

const READS = new Set(["list_objectives", "read_objective", "list_issues", "read_issue"]);

function whileReporting(api: PanelApi, workspaceId: string, t: PanelTool): PanelTool {
  return {
    ...t,
    handler: (a) =>
      run(() => {
        api.checkReporting(workspaceId);
        return t.handler(a);
      }),
  };
}

// The user's own session (an isolated one the user took over too): it reads
// the project.
function ownSessionToolset(api: PanelApi, project: Project, notesDir: string): PanelToolset {
  return {
    workerReporting: false,
    instructions: [
      role(project, "a session"),
      LANGUAGE,
      "Work directly with the user. You do not report to the project's lead or accept its assignments.",
      `Board, issues, sessions and history are read-only. Project notes are Markdown under ${notesDir}.`,
      VERIFY,
      HISTORY,
    ].join("\n\n"),
    tools: [
      ...[...boardTools(api, project.id), ...issueTools(api, project.id)].filter((t) =>
        READS.has(t.name),
      ),
      projectStatusTool(api, project.id),
      ...historyTools(api, project.id),
    ],
  };
}

// A worker's reports to its lead and its recall of the task. An isolated
// one names no objective and writes no context: it sees neither.
function reportTools(api: PanelApi, workspaceId: string, isolated: boolean): PanelTool[] {
  return [
    {
      name: "report_progress",
      description: "Tell the lead, briefly, what changes its plans; not milestones.",
      shape: { text: z.string() },
      handler: (a) => run(() => api.workerReport(workspaceId, String(a.text), false)),
      subagentRefusal: REPORT_REFUSAL,
    },
    {
      name: "finish_task",
      description: "Report completion or cancellation once per task. Moves doing tasks to review.",
      shape: {
        summary: z.string(),
        ...(!isolated && {
          context: z
            .string()
            .optional()
            .describe(`Your objective's new context (≤${LIMITS.context})`),
          objective_id: z.string().optional().describe("When you work on more than one"),
        }),
      },
      handler: (a) =>
        run(() =>
          api.workerReport(workspaceId, String(a.summary), true, {
            ...(typeof a.context === "string" && { context: a.context }),
            ...(typeof a.objective_id === "string" && { objectiveId: a.objective_id }),
          }),
        ),
      subagentRefusal: REPORT_REFUSAL,
    },
    {
      name: "current_task",
      description: isolated
        ? "Your assignment, lead updates and current board tasks."
        : "Assignment, lead updates and objectives. objective_id reads another objective in full.",
      shape: isolated ? {} : { objective_id: z.string().optional() },
      handler: (a) =>
        run(() =>
          api.currentTask(
            workspaceId,
            typeof a.objective_id === "string" ? a.objective_id : undefined,
          ),
        ),
    },
  ];
}
