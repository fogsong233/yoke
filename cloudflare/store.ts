import type { DurableObjectState } from "@cloudflare/workers-types";
import {
  Workspace,
  normalizeEvents,
  type WorkspaceCallbacks,
  type WorkspaceState,
  type Message,
} from "../service/src/workspace/workspace";
import { summarizeMessage } from "../service/src/workspace/summary";
import { RemoteHost } from "../service/src/session/remote";

const chunk = 512 * 1024;
const uncertain =
  "Center restarted during execution. Verify the result on the device before retrying. This request was not resent.";

type Saved = {
  meta: string;
  next: number;
  hot: Map<string, { position: number; message: Message; steering?: boolean }>;
};
type Options = { newestFirst?: boolean; limit?: number; offset?: number };

export class Store {
  recoveredInterrupted = false;
  private previous = new Map<string, Saved>();
  constructor(readonly state: DurableObjectState) {
    state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS history (
      workspace TEXT NOT NULL, position INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(workspace,position,part)
    )`);
  }

  private read(id: string, position: number) {
    const parts: Buffer[] = [];
    for (const row of this.state.storage.sql.exec<{ part: number; data: ArrayBuffer }>(
      "SELECT part,data FROM history WHERE workspace=? AND position=? ORDER BY part",
      id,
      position,
    )) {
      if (row.part !== parts.length) throw Error("Missing history fragment");
      parts.push(Buffer.from(row.data));
    }
    if (!parts.length) throw Error("Missing history record");
    return (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString();
  }

  private load(id: string, position: number) {
    const m = JSON.parse(this.read(id, position)) as Message;
    const live = this.previous.get(id)?.hot.get(m.id);
    return live?.message ?? m;
  }

  // A full first fragment may end inside a UTF-8 character or JSON string.
  // Only SQLite-filter complete records; verify fragmented candidates after joining.
  private *select(
    id: string,
    condition: string,
    values: (string | number)[],
    match: (m: Message) => boolean,
    newestFirst = true,
  ) {
    for (const row of this.state.storage.sql.exec<{ position: number; size: number }>(
      `SELECT position,length(data) AS size FROM history WHERE workspace=? AND position>=0 AND part=0 AND
       CASE WHEN length(data)>=${chunk} THEN 1 ELSE ${condition} END ORDER BY position ${newestFirst ? "DESC" : "ASC"}`,
      id,
      ...values,
    )) {
      const load = () => this.load(id, row.position);
      let message: Message | undefined;
      if (row.size >= chunk && !match((message = load()))) continue;
      yield {
        position: row.position,
        get message() {
          return (message ??= load());
        },
      };
    }
  }

  private find(id: string, key: string) {
    return this.select(
      id,
      "json_extract(CAST(data AS TEXT),'$.id')=?",
      [key],
      (m) => m.id === key,
    ).next().value;
  }

  message(id: string, key: string) {
    const live = this.previous.get(id)?.hot.get(key);
    if (live) return live.message;
    const m = this.find(id, key)?.message;
    if (m?.events) normalizeEvents(m.events);
    return m;
  }

  private *positions(id: string, { newestFirst = false, limit = -1, offset = 0 }: Options) {
    for (const row of this.state.storage.sql.exec<{ position: number }>(
      `SELECT position FROM history WHERE workspace=? AND position>=0 AND part=0
      ORDER BY position ${newestFirst ? "DESC" : "ASC"} LIMIT ? OFFSET ?`,
      id,
      limit,
      offset,
    ))
      yield row.position;
  }

  *messages(id: string, options: Options = {}): Generator<Message> {
    for (const position of this.positions(id, options)) {
      const message = this.load(id, position);
      if (message.events && !this.previous.get(id)?.hot.has(message.id))
        normalizeEvents(message.events);
      yield message;
    }
  }

  private summary(id: string, message: Message) {
    if (message.events && !this.previous.get(id)?.hot.has(message.id))
      normalizeEvents(message.events);
    return summarizeMessage(message);
  }

  page(id: string, before?: number | null, limit = 50) {
    const n = Math.min(200, Math.max(1, limit));
    const messages: Message[] = [];
    let hasMore = false;
    if (before == null) {
      for (const pos of this.positions(id, { newestFirst: true, limit: n + 1 })) {
        if (messages.length === n) {
          hasMore = true;
          break;
        }
        messages.push(this.summary(id, this.load(id, pos)));
      }
    } else {
      const stamp = "json_extract(CAST(data AS TEXT),'$.timestamp')";
      for (const item of this.select(id, stamp + "<?", [before], (m) => m.timestamp < before)) {
        if (messages.length === n) {
          hasMore = true;
          break;
        }
        messages.push(this.summary(id, item.message));
      }
    }
    messages.reverse();
    if (before != null) {
      const ties: Message[] = [];
      for (const { message } of this.select(
        id,
        "json_extract(CAST(data AS TEXT),'$.timestamp')=?",
        [before],
        (m) => m.timestamp === before,
      ))
        ties.push(this.summary(id, message));
      return { messages: messages.concat(ties.reverse()), hasMore };
    }
    return { messages, hasMore };
  }

  capacity() {
    return this.state.storage.sql
      .exec<{ messages: number; parts: number; bytes: number }>(
        "SELECT COUNT(CASE WHEN part=0 THEN 1 END) AS messages,COUNT(*) AS parts,COALESCE(SUM(length(data)),0) AS bytes FROM history WHERE position>=0",
      )
      .toArray()[0];
  }

  restore(hosts: Map<string, RemoteHost>, callbacks: WorkspaceCallbacks) {
    this.previous.clear();
    this.recoveredInterrupted = false;
    const result = new Map<string, Workspace>();
    const ids = this.state.storage.sql
      .exec<{ workspace: string }>(
        "SELECT workspace FROM history WHERE position=-1 AND part=0 ORDER BY rowid",
      )
      .toArray();
    for (const { workspace: id } of ids) {
      const meta = this.read(id, -1);
      const state = JSON.parse(meta) as WorkspaceState;
      const hot: Saved["hot"] = new Map();
      for (const item of this.select(
        id,
        `json_extract(CAST(data AS TEXT),'$.status') IN ('streaming','queued')
        OR json_extract(CAST(data AS TEXT),'$.steering')=1`,
        [],
        (m) => m.status === "streaming" || m.status === "queued" || !!m.steering,
      ))
        hot.set(item.message.id, item);
      for (const { delivered } of state.agents) {
        if (!delivered) continue;
        for (const key of [delivered.id, ...delivered.replies]) {
          if (hot.has(key)) continue;
          const item = this.find(id, key);
          if (item) hot.set(key, item);
        }
      }
      if (state.projectLink?.role === "worker") {
        const first = this.select(
          id,
          "json_extract(CAST(data AS TEXT),'$.kind')!='system'",
          [],
          (m) => m.kind !== "system",
          false,
        ).next().value;
        if (first) hot.set(first.message.id, first);
        let count = 0;
        for (const item of this.select(
          id,
          "json_extract(CAST(data AS TEXT),'$.from.role')='lead'",
          [],
          (m) => m.from?.role === "lead",
        )) {
          hot.set(item.message.id, item);
          if (++count === 5) break;
        }
        for (const position of this.positions(id, { newestFirst: true, limit: 8 })) {
          const message = this.load(id, position);
          hot.set(message.id, { position, message });
        }
      }
      if (
        [...hot.values()].some(({ message }) => message.status === "streaming" || message.steering)
      )
        this.recoveredInterrupted = true;
      state.messages = [...hot.values()]
        .sort((a, b) => a.position - b.position)
        .map((item) => item.message);
      const next = (this.positions(id, { newestFirst: true, limit: 1 }).next().value ?? -1) + 1;
      this.previous.set(id, { meta, hot, next });
      const registry = new Map(hosts);
      const device = state.hostId;
      if (!registry.has(device)) registry.set(device, new RemoteHost(device, device, "", () => {}));
      const w = Workspace.fromState(state, registry, callbacks);
      for (const m of w.messages) {
        if (hot.get(m.id)?.message.status !== "streaming") continue;
        m.status = "error";
        m.content += "\n\n" + uncertain;
      }
      for (const [agentId, a] of w.agents) {
        a.lastContext =
          this.select(
            id,
            `json_extract(CAST(data AS TEXT),'$.agentId')=? AND json_extract(CAST(data AS TEXT),'$.context') IS NOT NULL`,
            [agentId],
            (m) => m.agentId === agentId && !!m.context,
          ).next().value?.message.context ?? null;
      }
      this.save(w);
      result.set(id, w);
    }
    return result;
  }

  private write(id: string, position: number, value: string) {
    const sql = this.state.storage.sql;
    const bytes = Buffer.from(value);
    let part = 0;
    for (let start = 0; start < bytes.length; start += chunk)
      sql.exec(
        "INSERT OR REPLACE INTO history VALUES (?,?,?,?)",
        id,
        position,
        part++,
        bytes.subarray(start, start + chunk),
      );
    sql.exec(
      "DELETE FROM history WHERE workspace=? AND position=? AND part>=?",
      id,
      position,
      part,
    );
  }

  save(w: Workspace) {
    const previous = this.previous.get(w.id);
    const { messages, ...state } = w.getState();
    const meta = JSON.stringify(state);
    const dirty = w.takeChanged();
    const hot: Saved["hot"] = new Map();
    let next = previous?.next ?? 0;
    const keep = new Set<string>();
    for (const a of w.agents.values()) {
      for (const input of [a.input, a.delivered])
        if (input) {
          keep.add(input.id);
          for (const key of input.replies) keep.add(key);
        }
      if (a.currentMsg) keep.add(a.currentMsg.id);
    }
    if (messages && w.projectLink?.role === "worker") {
      const first = messages.find((m) => m.kind !== "system");
      if (first) keep.add(first.id);
      for (const m of messages.filter((m) => m.from?.role === "lead").slice(-5)) keep.add(m.id);
      for (const m of messages.slice(-8)) keep.add(m.id);
    }
    // Only a removal from the previous live set is a deletion. Gaps in
    // position survive restarts, so cancelling a queue never shifts cold rows.
    try {
      this.state.storage.transactionSync(() => {
        if (previous?.meta !== meta) this.write(w.id, -1, meta);
        if (!messages) return;
        const removed = new Set(previous?.hot.keys());
        for (const [i, m] of messages.entries()) {
          const old = previous?.hot.get(m.id);
          removed.delete(m.id);
          const position = old?.position ?? next++;
          if (!old || dirty.has(m.id) || old.steering !== m.steering)
            this.write(w.id, position, JSON.stringify(m));
          if (
            i >= messages.length - 2 ||
            m.status === "streaming" ||
            m.status === "queued" ||
            keep.has(m.id) ||
            m.events?.some(
              (e) =>
                (e.kind === "subagent_start" &&
                  (!e.subagent?.status || e.subagent.status === "running")) ||
                (e.kind === "tool_use" && e.toolResult == null),
            )
          )
            hot.set(m.id, { position, message: m, steering: m.steering });
        }
        for (const key of removed)
          this.state.storage.sql.exec(
            "DELETE FROM history WHERE workspace=? AND position=?",
            w.id,
            previous!.hot.get(key)!.position,
          );
      });
      if (messages) w.messages = messages.filter((m) => hot.has(m.id));
      this.previous.set(w.id, { meta, hot, next });
    } catch {
      this.state.abort("Failed to persist workspace");
    }
  }

  delete(id: string) {
    this.state.storage.sql.exec("DELETE FROM history WHERE workspace=?", id);
    this.previous.delete(id);
  }
}
