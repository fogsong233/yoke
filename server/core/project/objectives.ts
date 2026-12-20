import TOML from "@iarna/toml";

// A project's objectives: one TOML file per objective under
// <dir>/<area>/<name>.toml, so the lead (through its tools), the user (by
// hand) and git diffs can all read them. The id is the path: "area/name".
//
// What the user decides in passing is recorded here too: what is put off
// (status "later"), what is not done at all ("dropped": its title and the
// reason only, so it is not proposed again), priorities, and which
// objectives need which first. A done objective is deleted.

export const OBJECTIVE_STATUSES = ["active", "later", "done", "dropped"] as const;
export const PRIORITIES = ["high", "normal", "low"] as const;
export const TASK_STATES = ["todo", "doing", "review", "done", "dropped"] as const;

export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type TaskState = (typeof TASK_STATES)[number];

export interface Task {
  id: string;
  text: string;
  state: TaskState;
  // The worker session carrying it out.
  session?: string;
}

// A question to settle; settled once it has an outcome.
export interface Decision {
  id: string;
  question: string;
  outcome?: string;
}

export interface Objective {
  id: string;
  area: string;
  title: string;
  // What it is for, in a sentence or two.
  goal: string;
  status: ObjectiveStatus;
  priority: Priority;
  // Why it is put off or dropped, or why the priority.
  reason?: string;
  // Where things stand now (markdown), and when and at which commit of the
  // writer's folder it was written.
  context?: string;
  contextWritten?: number;
  contextCommit?: string;
  // Objectives that must come first.
  dependsOn: string[];
  tasks: Task[];
  decisions: Decision[];
  // Worker sessions that worked on it.
  sessions: string[];
  // Links to design docs (markdown).
  notes?: string;
  updatedAt: number;
  // In the archive, out of the board's main view: read and deleted, never
  // written. Where the file lives, not a field in it.
  archived?: boolean;
}

// A file that could not be read stays visible (and is never written over)
// until someone fixes it.
export interface BrokenObjective {
  id: string;
  error: string;
  archived?: boolean;
}

// What the tools accept, in characters: the board holds where things stand,
// not how they got there. Text already longer still reads.
export const LIMITS = { context: 1000, notes: 500, task: 200, decision: 300 } as const;

// A board text over its limit, refused with what to do instead.
export function checkLength(
  what: string,
  text: string | undefined,
  limit: number,
  hint = "where things stand now, not how they got there",
): void {
  if (text === undefined || text.length <= limit) return;
  throw new Error(
    `${what} is ${text.length} characters, over the ${limit} the board takes. Rewrite it shorter: ${hint}; the history keeps everything said and done.`,
  );
}

// When a text is written, and the commit its writer's folder was at.
export interface Stamp {
  at: number;
  commit?: string;
}

// A task is one line.
export function checkTask(text: string | undefined): void {
  if (text?.includes("\n")) throw new Error("A task is one line: say the rest in the context");
  checkLength("The task", text, LIMITS.task);
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
export function checkId(id: string): void {
  if (!ID_PATTERN.test(id)) {
    throw new Error(`Bad objective id "${id}": use area/name, lowercase letters, digits and -`);
  }
}

const KEYS = new Set([
  "title",
  "goal",
  "status",
  "priority",
  "reason",
  "context",
  "context_written",
  "context_commit",
  "depends_on",
  "sessions",
  "updated",
  "notes",
  "tasks",
  "decisions",
]);
const TASK_KEYS = new Set(["id", "text", "state", "session"]);
const DECISION_KEYS = new Set(["id", "question", "outcome"]);

export function parse(id: string, text: string, mtimeMs = Date.now()): Objective {
  const raw = TOML.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>;
  // A misspelt key (depends = …) would otherwise vanish without a trace.
  for (const key of Object.keys(raw)) if (!KEYS.has(key)) throw new Error(`unknown key ${key}`);
  const str = (key: string, required = false): string | undefined => {
    const v = raw[key];
    if (v === undefined || v === "") {
      if (required) throw new Error(`missing ${key}`);
      return undefined;
    }
    if (typeof v !== "string") throw new Error(`${key} must be a string`);
    return v;
  };
  const oneOf = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const v = raw[key] ?? fallback;
    if (!allowed.includes(v as T)) throw new Error(`${key} must be one of ${allowed.join(", ")}`);
    return v as T;
  };
  const list = (key: string): unknown[] => {
    const v = raw[key] ?? [];
    if (!Array.isArray(v)) throw new Error(`${key} must be a list`);
    return v;
  };
  const tables = (key: string, allowed: Set<string>): Array<Record<string, unknown>> =>
    list(key).map((v, i) => {
      if (typeof v !== "object" || v === null) throw new Error(`${key} entries must be tables`);
      for (const k of Object.keys(v)) {
        if (!allowed.has(k)) throw new Error(`unknown key ${key}[${i}].${k}`);
      }
      return v as Record<string, unknown>;
    });
  const updated = raw.updated;
  const written = raw.context_written;
  if (written !== undefined && !(written instanceof Date)) {
    throw new Error("context_written must be a date and time");
  }
  const status = oneOf("status", OBJECTIVE_STATUSES, "active");

  const taskRows = tables("tasks", TASK_KEYS);
  const taskIds = itemIds(taskRows, "t", "tasks");
  const decisionRows = tables("decisions", DECISION_KEYS);
  const decisionIds = itemIds(decisionRows, "d", "decisions");
  return {
    id,
    area: id.split("/")[0],
    title: str("title", true)!,
    // A dropped objective may be only its title and the reason.
    goal: str("goal", status !== "dropped") ?? "",
    status,
    priority: oneOf("priority", PRIORITIES, "normal"),
    ...optional("reason", str("reason")),
    ...optional("context", str("context")),
    ...(written instanceof Date && { contextWritten: written.getTime() }),
    ...optional("contextCommit", str("context_commit")),
    dependsOn: strings(list("depends_on"), "depends_on"),
    tasks: taskRows.map((o, i) => {
      const field = entryField(o, `tasks[${i}]`);
      const state = o.state ?? "todo";
      if (!TASK_STATES.includes(state as TaskState)) {
        throw new Error(`tasks[${i}].state must be one of ${TASK_STATES.join(", ")}`);
      }
      return {
        id: taskIds[i],
        text: field("text") ?? "",
        state: state as TaskState,
        ...optional("session", field("session")),
      };
    }),
    decisions: decisionRows.map((o, i) => {
      const field = entryField(o, `decisions[${i}]`);
      return {
        id: decisionIds[i],
        question: field("question") ?? "",
        ...optional("outcome", field("outcome")),
      };
    }),
    sessions: strings(list("sessions"), "sessions"),
    ...optional("notes", str("notes")),
    updatedAt: updated instanceof Date ? updated.getTime() : mtimeMs,
  };
}

// Item ids as written, the missing ones numbered after the highest (so an
// entry added by hand never takes another's id); duplicates are an error.
function itemIds(rows: Array<Record<string, unknown>>, prefix: string, key: string): string[] {
  const given = rows.map((r, i) => {
    const v = r.id;
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string") throw new Error(`${key}[${i}].id must be a string`);
    return v;
  });
  let next = Math.max(
    0,
    ...given.map((v) => (v?.startsWith(prefix) ? Number(v.slice(1)) || 0 : 0)),
  );
  const ids = given.map((v) => v ?? `${prefix}${++next}`);
  const dup = ids.find((v, i) => ids.indexOf(v) !== i);
  if (dup) throw new Error(`${key}: id ${dup} is used twice`);
  return ids;
}

// A string field of a [[tasks]] or [[decisions]] entry; "" counts as absent.
function entryField(o: Record<string, unknown>, where: string) {
  return (key: string): string | undefined => {
    const v = o[key];
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string") throw new Error(`${where}.${key} must be a string`);
    return v;
  };
}

function strings(list: unknown[], key: string): string[] {
  if (!list.every((v): v is string => typeof v === "string")) {
    throw new Error(`${key} must be a list of strings`);
  }
  return list;
}

function optional<K extends string>(key: K, v: string | undefined): Partial<Record<K, string>> {
  return v === undefined ? {} : ({ [key]: v } as Record<K, string>);
}

// A dropped objective kept as its title and the reason only, so it is not
// proposed again.
export function isTombstone(o: Objective): boolean {
  return (
    o.status === "dropped" &&
    o.priority === "normal" &&
    !o.goal &&
    !o.context &&
    !o.notes &&
    o.dependsOn.length === 0 &&
    o.tasks.length === 0 &&
    o.decisions.length === 0 &&
    o.sessions.length === 0
  );
}

// Hand-written so the files stay pleasant to read and edit: multi-line text
// as """ blocks, fields in a fixed order.
export function serialize(o: Objective): string {
  const lines: string[] = [
    "# A project objective (agent-team). Edit freely; comments are not kept when the lead rewrites it.",
  ];
  const put = (key: string, v: string | undefined) => {
    if (v !== undefined && v !== "") lines.push(`${key} = ${tomlString(v)}`);
  };
  put("title", o.title);
  if (isTombstone(o)) {
    lines.push(`status = "dropped"`);
    put("reason", o.reason);
    lines.push(`updated = ${new Date(o.updatedAt).toISOString()}`);
    return lines.join("\n") + "\n";
  }
  put("goal", o.goal);
  lines.push(`status = "${o.status}"`, `priority = "${o.priority}"`);
  put("reason", o.reason);
  lines.push(`depends_on = [${o.dependsOn.map(tomlString).join(", ")}]`);
  if (o.sessions.length) lines.push(`sessions = [${o.sessions.map(tomlString).join(", ")}]`);
  lines.push(`updated = ${new Date(o.updatedAt).toISOString()}`);
  if (o.context && o.contextWritten !== undefined) {
    lines.push(`context_written = ${new Date(o.contextWritten).toISOString()}`);
  }
  if (o.context) put("context_commit", o.contextCommit);
  put("context", o.context);
  put("notes", o.notes);
  for (const t of o.tasks) {
    lines.push("", "[[tasks]]", `id = ${tomlString(t.id)}`, `text = ${tomlString(t.text)}`);
    lines.push(`state = "${t.state}"`);
    if (t.session) lines.push(`session = ${tomlString(t.session)}`);
  }
  for (const d of o.decisions) {
    lines.push("", "[[decisions]]", `id = ${tomlString(d.id)}`);
    lines.push(`question = ${tomlString(d.question)}`);
    if (d.outcome) lines.push(`outcome = ${tomlString(d.outcome)}`);
  }
  return lines.join("\n") + "\n";
}

// A TOML basic string (multi-line when the text has line breaks). Lone
// surrogates cannot be encoded and become U+FFFD.
export function tomlString(raw: string): string {
  const s = raw.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "\uFFFD",
  );
  const control = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  if (!s.includes("\n")) {
    return `"${s.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\u0000-\u001f\u007f]/g, control)}"`;
  }
  // Multi-line: a quote followed by two more, or the last character, would
  // close the string; escape those.
  const body = s
    .replace(/\\/g, "\\\\")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, control)
    .replace(/"(?=""|$)/g, '\\"');
  return `"""\n${body}"""`;
}

// Dependency view over the whole set: what still blocks each objective,
// what it unblocks, prerequisites given up (dropped: they never block), and
// references to objectives that do not exist.
export interface DependencyInfo {
  blockedBy: string[];
  unblocks: string[];
  dropped: string[];
  missing: string[];
}

export function dependencies(objectives: Objective[]): Map<string, DependencyInfo> {
  const byId = new Map(objectives.map((o) => [o.id, o]));
  const info = new Map<string, DependencyInfo>(
    objectives.map((o) => [o.id, { blockedBy: [], unblocks: [], dropped: [], missing: [] }]),
  );
  for (const o of objectives) {
    const own = info.get(o.id)!;
    for (const dep of o.dependsOn) {
      const target = byId.get(dep);
      if (!target) {
        own.missing.push(dep);
        continue;
      }
      info.get(dep)!.unblocks.push(o.id);
      if (target.status === "dropped") own.dropped.push(dep);
      else if (target.status !== "done") own.blockedBy.push(dep);
    }
  }
  return info;
}

// A chain of prerequisites leading from `start` back to itself, if any. A
// cycle elsewhere that does not pass through `start` is not its concern.
export function cycleThrough(objectives: Objective[], start: string): string[] | null {
  const byId = new Map(objectives.map((o) => [o.id, o]));
  const seen = new Set<string>();
  const path: string[] = [start];
  const visit = (id: string): boolean => {
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (dep === start) {
        path.push(dep);
        return true;
      }
      if (seen.has(dep)) continue;
      seen.add(dep);
      path.push(dep);
      if (visit(dep)) return true;
      path.pop();
    }
    return false;
  };
  return visit(start) ? path : null;
}
