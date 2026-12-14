import { createHash } from "node:crypto";
import { entriesOf, type Entry } from "../service/src/workspace/history-entries";
import { snippets } from "../service/src/workspace/snippets";
import type {
  EntryInfo,
  EntryText,
  Hit,
  SearchQuery,
  SearchResult,
} from "../service/src/workspace/history-index";
import type { Message, Workspace } from "../service/src/workspace/workspace";
import type { Store } from "./store";

type Pointer = { session: string; message: string; index: number };
export class History {
  private entriesById = new Map<number, Pointer>();
  constructor(
    private store: Store,
    private workspaces: Map<string, Workspace>,
  ) {}
  private describe(session: string, m: Message, e: Entry, index: number): EntryInfo {
    const pointer = { session, message: m.id, index };
    const entry =
      createHash("sha256").update(JSON.stringify(pointer)).digest().readUIntBE(0, 6) + 1;
    this.entriesById.set(entry, pointer);
    if (this.entriesById.size > 4096)
      this.entriesById.delete(this.entriesById.keys().next().value!);
    return {
      session,
      message: m.id,
      entry,
      ts: m.timestamp,
      depth: e.depth,
      role: e.role,
      kind: e.kind,
      tool: e.tool,
      lineCount: e.text.split("\n").length,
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
    const ptr = this.entriesById.get(entry);
    if (!ptr) return Promise.resolve(null);
    const m = this.store.message(ptr.session, ptr.message);
    const e = m && entriesOf(m)[ptr.index];
    if (!e || !m) return Promise.resolve(null);
    const start = Math.max(1, from);
    const lines = e.text.split("\n").slice(start - 1, start - 1 + count);
    if (lines.length) lines[0] = lines[0].slice(fromChar);
    return Promise.resolve({ ...this.describe(ptr.session, m, e, ptr.index), from: start, lines });
  }
  sql(): Promise<never> {
    return Promise.reject(
      Error("SQL access is unavailable on the hosted center. Use search_history."),
    );
  }
  async sidebar(query: string) {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const { hits } = await this.search({
      terms,
      depth: "main",
      kinds: ["said"],
      limit: 50,
      lines: 1,
    });
    return snippets(hits, new Map([...this.workspaces.values()].map((w) => [w.id, w.name])), terms);
  }
  search(q: SearchQuery): Promise<SearchResult> {
    if (q.regex) return Promise.reject(Error("Use literal search on the hosted center."));
    const lower = (s: string) => (q.caseSensitive ? s : s.toLowerCase());
    const terms = q.terms.map(lower);
    const hits: Hit[] = [];
    const cap = Math.max(1, Math.min(q.limit, 200)),
      offset = Math.min(q.offset ?? 0, 1000);
    let more = false;
    for (const id of q.sessions ?? this.workspaces.keys()) {
      if (!this.workspaces.has(id)) continue;
      const single = q.message ? this.store.message(id, q.message) : undefined;
      const source = q.message
        ? single
          ? [single]
          : []
        : this.store.messages(id, { newestFirst: true });
      for (const m of source) {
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
          const lines = e.text.split("\n");
          const chosen: number[] = [];
          for (let j = 0; j < lines.length; j++)
            if (!terms.length || terms.some((t) => lower(lines[j]).includes(t))) chosen.push(j);
          const rows = new Set<number>();
          const context = Math.min(q.context ?? 0, 10);
          const show = chosen.slice(0, Math.min(q.lines ?? 3, 100));
          for (const n of show)
            for (
              let j = Math.max(0, n - context);
              j <= Math.min(n + context, lines.length - 1);
              j++
            )
              rows.add(j);
          hits.push({
            ...this.describe(id, m, e, i),
            lines: [...rows].map((n) => ({
              n: n + 1,
              text: lines[n].slice(0, 8192),
              match: chosen.includes(n),
            })),
            moreLines: chosen.length - show.length,
            ...(call && e.call != null
              ? {
                  call: {
                    entry: this.describe(id, m, call, e.call).entry,
                    head: call.text.slice(0, 160),
                  },
                }
              : {}),
          });
          hits.sort((a, b) => b.ts - a.ts);
          if (hits.length > cap + offset) {
            hits.pop();
            more = true;
          }
        }
        if (more && m.timestamp < hits[hits.length - 1].ts) break;
      }
    }
    return Promise.resolve({ hits: hits.slice(offset), more, pending: 0 });
  }
}
