import { createHash } from "node:crypto";
import { entriesOf, type Entry } from "../service/src/workspace/history-entries";
import { snippets } from "../service/src/workspace/snippets";
import type {
  SessionRow,
  SqlResult,
  EntryInfo,
  EntryText,
  Hit,
  SearchQuery,
  SearchResult,
} from "../service/src/workspace/history-index";
import type { Message, Workspace } from "../service/src/workspace/workspace";
import type { Store } from "./store";
import { queryHistory, lineCount as countLines } from "./history-query";
import { historyPattern } from "./history-pattern";

export const historyToolDescriptions = {
  query_history:
    "Hosted history: one read-only SELECT over scoped sessions(id,name,cwd,project,role,created_at,last_active,archived_at), messages(session,id,ts,kind,status) or entries(id,session,message,ts,kind,role,tool,depth,lines,call,duration_ms,text). Use named columns, AS aliases, AND comparisons or IS [NOT] NULL, COUNT/SUM/AVG/MIN/MAX, GROUP BY, ORDER BY column or alias, LIMIT/OFFSET. No joins, raw bodies, FTS or subqueries. Times in ms. At most 200 rows. Use search_history for readable entry handles.",
  search_history:
    "Search recorded sessions newest first. All words and the optional RE2 regex must match. Regex defaults to case-insensitive; ^ and $ match line boundaries. No lookaround or backreferences. Max 192 pattern characters and 256 instructions. Narrow scope on budget errors. Hits include ids for read_entry and read_session.",
};

function fingerprint(e: Entry) {
  return createHash("sha256")
    .update(JSON.stringify([e.kind, e.depth, e.role, e.tool]))
    .update(e.text)
    .digest("hex");
}

function* linesOf(text: string) {
  let start = 0;
  for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
    yield text.slice(start, end);
    start = end + 1;
  }
  yield text.slice(start);
}

function reference(session: string, message: string, e: Entry, index: number) {
  const pointer = { session, message, index, hash: fingerprint(e) };
  const entry = createHash("sha256").update(JSON.stringify(pointer)).digest().readUIntBE(0, 6) + 1;
  return { entry, pointer };
}

export class History {
  constructor(
    private store: Store,
    private workspaces: Map<string, Workspace>,
  ) {}
  private describe(
    session: string,
    m: Message,
    e: Entry,
    index: number,
    lineCount = countLines(e.text),
    persist = true,
  ): EntryInfo {
    const { entry, pointer } = reference(session, m.id, e, index);
    if (persist && this.store.catalog.remember(entry, pointer)) this.store.checkCapacity();
    return {
      session,
      message: m.id,
      entry,
      ts: m.timestamp,
      depth: e.depth,
      role: e.role,
      kind: e.kind,
      tool: e.tool,
      lineCount,
    };
  }
  entries(session: string, messages: string[]) {
    return Promise.resolve(
      messages.flatMap((id) => {
        const m = this.store.message(session, id);
        return m
          ? entriesOf(m).map((e, i) => ({
              ...this.describe(session, m, e, i),
              head: e.text.split("\n", 1)[0].slice(0, 512),
            }))
          : [];
      }),
    );
  }
  read(entry: number, from: number, count: number, fromChar = 0): Promise<EntryText | null> {
    const ptr = this.store.catalog.pointer(entry);
    if (!ptr || !this.workspaces.has(ptr.session)) return Promise.resolve(null);
    const m = this.store.message(ptr.session, ptr.message);
    if (!m) return Promise.resolve(null);
    const items = entriesOf(m);
    let index = ptr.index;
    if (!items[index] || fingerprint(items[index]) !== ptr.hash)
      index = items.findIndex((item) => fingerprint(item) === ptr.hash);
    if (index < 0) return Promise.resolve(null);
    const e = items[index];
    const start = Math.max(1, from);
    const lines: string[] = [];
    let n = 0;
    for (const line of linesOf(e.text)) {
      if (++n < start) continue;
      if (lines.length >= count) break;
      lines.push(line);
    }
    if (lines.length) lines[0] = lines[0].slice(fromChar);
    return Promise.resolve({
      ...this.describe(ptr.session, m, e, index, undefined, false),
      entry,
      from: start,
      lines,
    });
  }
  async sql(query: string, sessions: SessionRow[], maxRows: number): Promise<SqlResult> {
    const scope = new Map<string, SessionRow>();
    for (const s of sessions) if (this.workspaces.has(s.id)) scope.set(s.id, s);
    return Promise.resolve(
      queryHistory(
        query,
        [...scope.values()],
        maxRows,
        this.store,
        (session, message, e, index) => reference(session, message, e, index).entry,
      ),
    );
  }
  async sidebar(query: string) {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const { hits } = await this.search(
      {
        terms,
        depth: "main",
        kinds: ["said"],
        limit: 50,
        lines: 1,
      },
      false,
    );
    return snippets(hits, new Map([...this.workspaces.values()].map((w) => [w.id, w.name])), terms);
  }
  private *recent(q: SearchQuery) {
    const mainOnly = q.depth === "main" && q.kinds?.length === 1 && q.kinds[0] === "said";
    let remaining = 16 * 1024 * 1024,
      scans = 30000;
    const sources = new Map<string, { messages: Iterator<Message>; head: Message }>();
    const advance = (id: string, messages: Iterator<Message>) => {
      const next = messages.next();
      if (next.done) sources.delete(id);
      else {
        if (
          q.regex &&
          (--scans < 0 || (remaining -= Buffer.byteLength(JSON.stringify(next.value))) < 0)
        )
          throw Error("Regex scan budget exceeded. Narrow the search scope.");
        sources.set(id, { messages, head: next.value });
      }
    };
    try {
      for (const id of q.sessions ?? this.workspaces.keys()) {
        if (!this.workspaces.has(id) || sources.has(id)) continue;
        if (q.message) {
          const single = this.store.message(id, q.message);
          if (single) advance(id, [single].values());
        } else if (mainOnly) advance(id, this.store.mainMessages(id));
        else advance(id, this.store.messages(id, { newestFirst: true }));
      }
      while (sources.size) {
        let latest: string | undefined;
        for (const [id, { head }] of sources)
          if (latest === undefined || head.timestamp > sources.get(latest)!.head.timestamp)
            latest = id;
        const id = latest!;
        const { messages, head } = sources.get(id)!;
        yield { id, m: head };
        advance(id, messages);
      }
    } finally {
      for (const { messages } of sources.values()) messages.return?.();
    }
  }
  async search(q: SearchQuery, persist = true): Promise<SearchResult> {
    const regex = q.regex ? historyPattern(q.regex, !!q.caseSensitive) : undefined;
    const lower = (s: string) => (q.caseSensitive ? s : s.toLowerCase());
    const terms = q.terms.map(lower);
    const hits: Hit[] = [];
    const cap = Number.isFinite(q.limit) ? Math.max(1, Math.min(Math.trunc(q.limit), 200)) : 20;
    let skip = q.offset ?? 0;
    let output = 1024 * 1024;
    for (const { id, m } of this.recent(q)) {
      if (
        (q.since !== undefined && m.timestamp < q.since) ||
        (q.until !== undefined && m.timestamp >= q.until)
      )
        continue;
      if (
        q.depth === "main" &&
        q.kinds?.length === 1 &&
        q.kinds[0] === "said" &&
        !terms.every((t) => lower(m.content).includes(t))
      )
        continue;
      const items = entriesOf(m);
      for (const [i, e] of items.entries()) {
        if ((q.depth === "main" && e.depth !== 0) || (q.depth === "subagents" && !e.depth))
          continue;
        if (q.kinds?.length && !q.kinds.includes(e.kind)) continue;
        if (q.tool && e.tool !== q.tool && !e.tool?.endsWith("__" + q.tool)) continue;
        const call = e.call != null ? items[e.call] : undefined;
        if (q.call && (!call || !lower(call.text).includes(lower(q.call)))) continue;
        const text = lower(e.text);
        if (!terms.every((t) => text.includes(t))) continue;
        if (regex && !regex(e.text)) continue;
        if (skip > 0) {
          skip--;
          continue;
        }
        if (hits.length === cap) return Promise.resolve({ hits, more: true, pending: 0 });
        const context = Math.max(0, Math.min(Math.trunc(q.context ?? 0), 10));
        const limit = Math.max(0, Math.min(Math.trunc(q.lines ?? 3), 100));
        const rows: Hit["lines"] = [];
        const prior: Hit["lines"] = [];
        let matches = 0,
          through = 0,
          n = 0;
        for (const line of linesOf(e.text)) {
          n++;
          const value = terms.length ? lower(line) : line;
          const match =
            (!terms.length && !regex) || terms.some((t) => value.includes(t)) || !!regex?.(line);
          if (match && ++matches <= limit) {
            rows.push(...prior);
            prior.length = 0;
            through = n + context;
          }
          if (n <= through) rows.push({ n, text: line.slice(0, 8192), match });
          else if (context && matches < limit) {
            prior.push({ n, text: line.slice(0, 8192), match });
            if (prior.length > context) prior.shift();
          }
        }
        if (regex && (output -= Buffer.byteLength(JSON.stringify(rows))) < 0)
          throw Error("Regex output budget exceeded. Request fewer lines or hits.");
        hits.push({
          ...this.describe(id, m, e, i, n, persist),
          lines: rows,
          moreLines: Math.max(0, matches - limit),
          ...(call && e.call != null
            ? {
                call: {
                  entry: this.describe(id, m, call, e.call, undefined, persist).entry,
                  head: call.text.slice(0, 160),
                },
              }
            : {}),
        });
      }
    }
    return Promise.resolve({ hits, more: false, pending: 0 });
  }
}
