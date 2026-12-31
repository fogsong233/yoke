import type { PermissionPolicy } from "../core/permissions/policy";
import type { Widget } from "yoke-wire/protocol/plugin";
import type { DurableObjectState } from "@cloudflare/workers-types";
import {
  Workspace,
  normalizeEvents,
  type WorkspaceCallbacks,
  type WorkspaceState,
  type Message,
} from "../core/workspace/workspace";
import { summarizeMessage } from "../core/workspace/summary";
import { RemoteHost } from "../core/remote";
import { HistoryCatalog } from "./history-catalog";
import { NodeMessageStore, type PersistNodeMessage } from "../core/workspace/node-sync";
import { UsageLedger } from "../core/usage/ledger";

const chunk = 512 * 1024;
const uncertain =
  "Center restarted during execution. Verify the result on the device before retrying. This request was not resent.";

type Saved = {
  meta: string;
  next: number;
  hot: Map<string, { position: number; message: Message; steering?: boolean }>;
};
type Options = { newestFirst?: boolean; limit?: number; offset?: number };
export interface RegisteredNodeRecord {
  id: string;
  label: string | null;
  createdAt: number;
}

export class Store {
  private usageLedger?: UsageLedger;
  usage() {
    return (this.usageLedger ??= new UsageLedger((query, ...params) =>
      this.state.storage.sql.exec(query, ...params),
    ));
  }
  private nodeMessages?: NodeMessageStore;
  recordNodeMessage: PersistNodeMessage = async (host, message) => {
    const store = (this.nodeMessages ??= new NodeMessageStore((query, ...params) =>
      this.state.storage.sql.exec<{ body?: string }>(query, ...params),
    ));
    store.record(host, message);
    this.checkCapacity();
    await this.state.storage.sync();
  };

  recoveredInterrupted = false;
  readonly catalog: HistoryCatalog;
  private previous = new Map<string, Saved>();
  private readonly budgetBytes: number;
  private pressure = 0;
  constructor(
    readonly state: DurableObjectState,
    { budgetBytes = 1_000_000_000 }: { budgetBytes?: number } = {},
  ) {
    if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0)
      throw Error("Invalid storage budget");
    this.budgetBytes = budgetBytes;
    state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS history (
      workspace TEXT NOT NULL, position INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(workspace,position,part)
    )`);
    state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS registered_nodes (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      label TEXT,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    )`);
    state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS permission_policy (
      id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL
    )`);
    this.catalog = new HistoryCatalog(state);
    this.checkCapacity();
  }

  loadPermissions(): unknown {
    const [row] = this.state.storage.sql.exec<{ body: string }>(
      "SELECT body FROM permission_policy WHERE id=1",
    );
    return row && (JSON.parse(row.body) as unknown);
  }

  savePermissions({ revision, rules }: PermissionPolicy): void {
    this.state.storage.sql.exec(
      "INSERT INTO permission_policy VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      JSON.stringify({ revision, rules }),
    );
  }

  checkCapacity() {
    const bytes = this.state.storage.sql.databaseSize;
    const ratio = bytes / this.budgetBytes;
    const level = ratio >= 0.95 ? 95 : ratio >= 0.8 ? 80 : 0;
    if (level > this.pressure)
      console.warn("SQLite capacity threshold reached", {
        bytes,
        budgetBytes: this.budgetBytes,
        thresholdPercent: level,
      });
    this.pressure = level;
    return { bytes, budgetBytes: this.budgetBytes, thresholdPercent: level };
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

  private advance(id: string, limit: number) {
    const result = this.catalog.advance(
      id,
      (position) => JSON.parse(this.read(id, position)) as Message,
      limit,
    );
    if (result.count) this.checkCapacity();
    return result;
  }

  backfill(id: string) {
    return this.advance(id, 32).ready;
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
    indexed: string,
    condition: string,
    values: (string | number)[],
    match: (m: Message) => boolean,
    newestFirst = true,
    end?: number,
  ) {
    const ready = this.catalog.ready(id);
    for (const row of this.state.storage.sql.exec<{ position: number; size: number }>(
      ready
        ? `SELECT position,0 AS size FROM history_catalog WHERE workspace=? ${end === undefined ? "" : "AND position<?"} AND ${indexed} ORDER BY position ${newestFirst ? "DESC" : "ASC"}`
        : `SELECT position,length(data) AS size FROM history WHERE workspace=? AND position>=0 ${end === undefined ? "" : "AND position<?"} AND part=0 AND
       CASE WHEN length(data)>=${chunk} THEN 1 ELSE ${condition} END ORDER BY position ${newestFirst ? "DESC" : "ASC"}`,
      id,
      ...(end === undefined ? [] : [end]),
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
      "message=?",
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
    for (const row of this.state.storage.sql.exec<{ position: number; first: number }>(
      `SELECT position,min(part) AS first FROM history WHERE workspace=? AND position>=0
      GROUP BY position ORDER BY position ${newestFirst ? "DESC" : "ASC"} LIMIT ? OFFSET ?`,
      id,
      limit,
      offset,
    )) {
      if (row.first !== 0) throw Error("Missing history fragment");
      yield row.position;
    }
  }

  private normalized(id: string, message: Message) {
    if (message.events && !this.previous.get(id)?.hot.has(message.id))
      normalizeEvents(message.events);
    return message;
  }

  *messages(id: string, options: Options = {}): Generator<Message> {
    for (const position of this.positions(id, options))
      yield this.normalized(id, this.load(id, position));
  }

  *mainMessages(id: string): Generator<Message> {
    for (const row of this.state.storage.sql.exec<{ position: number; fields: string | null }>(
      this.backfill(id)
        ? "SELECT position,fields FROM history_catalog WHERE workspace=? ORDER BY position DESC"
        : `SELECT position, CASE WHEN length(data)<${chunk} THEN
      json_extract(CAST(data AS TEXT),'$.id','$.timestamp','$.kind','$.content','$.agentId','$.status') END AS fields
      FROM history WHERE workspace=? AND position>=0 AND part=0 ORDER BY position DESC`,
      id,
    )) {
      if (row.fields == null) {
        yield this.normalized(id, this.load(id, row.position));
        continue;
      }
      const [key, timestamp, kind, content, agentId, status] = JSON.parse(row.fields) as [
        string,
        number,
        Message["kind"],
        string,
        Message["agentId"],
        Message["status"],
      ];
      const live = this.previous.get(id)?.hot.get(key);
      yield live?.message ?? { id: key, timestamp, kind, content, agentId, status };
    }
  }

  private summary(id: string, message: Message) {
    return summarizeMessage(this.normalized(id, message));
  }

  page(id: string, before?: number | null, limit = 50) {
    const n = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.trunc(limit))) : 50;
    if (before != null && !Number.isFinite(before)) throw Error("Invalid history cursor");
    const messages: Message[] = [];
    let hasMore = false;
    const ties: Message[] = [];
    const ready = this.backfill(id);
    if (ready && before != null) {
      const sql = this.state.storage.sql;
      for (const row of sql.exec<{ position: number }>(
        `SELECT position FROM history_catalog WHERE workspace=? AND stamp<? ORDER BY position DESC LIMIT ?`,
        id,
        before,
        n + 1,
      )) {
        if (messages.length === n) {
          hasMore = true;
          break;
        }
        messages.push(this.summary(id, this.load(id, row.position)));
      }
      for (const row of sql.exec<{ position: number }>(
        "SELECT position FROM history_catalog WHERE workspace=? AND stamp=? ORDER BY position DESC",
        id,
        before,
      ))
        ties.push(this.summary(id, this.load(id, row.position)));
    } else if (before == null) {
      for (const pos of this.positions(id, { newestFirst: true, limit: n + 1 })) {
        if (messages.length === n) {
          hasMore = true;
          break;
        }
        messages.push(this.summary(id, this.load(id, pos)));
      }
    } else {
      const stamp = "json_extract(CAST(data AS TEXT),'$.timestamp')";
      let remaining: number | undefined;
      for (const row of this.state.storage.sql.exec<{ position: number; stamp: number | null }>(
        `SELECT position,CASE WHEN length(data)<${chunk} THEN ${stamp} END AS stamp
        FROM history WHERE workspace=? AND position>=0 AND part=0 AND (stamp IS NULL OR stamp<=?)
        ORDER BY position DESC`,
        id,
        before,
      )) {
        const loaded = row.stamp == null ? this.load(id, row.position) : undefined;
        const time = row.stamp ?? loaded!.timestamp;
        if (time > before) continue;
        if (time < before && messages.length === n) {
          hasMore = true;
          remaining = row.position;
          break;
        }
        (time === before ? ties : messages).push(
          this.summary(id, loaded ?? this.load(id, row.position)),
        );
      }
      // Late ties may be separated by older messages. Only scan the untouched prefix.
      if (remaining !== undefined)
        for (const { message } of this.select(
          id,
          "stamp=?",
          stamp + "=?",
          [before],
          (m) => m.timestamp === before,
          true,
          remaining,
        ))
          ties.push(this.summary(id, message));
    }
    return { messages: messages.reverse().concat(ties.reverse()), hasMore };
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
    // Seek to the first fragment of each workspace using the original primary key.
    type FirstRow = { workspace: string; rowid: number; position: number; part: number };
    const ids: FirstRow[] = [];
    let last: string | undefined;
    for (;;) {
      const row: FirstRow | undefined = this.state.storage.sql
        .exec<FirstRow>(
          `SELECT workspace,rowid,position,part FROM history ${last == null ? "" : "WHERE workspace>?"}
           ORDER BY workspace,position,part LIMIT 1`,
          ...(last == null ? [] : [last]),
        )
        .toArray()[0];
      if (!row) break;
      if (row.position !== -1 || row.part !== 0) throw Error("Missing history fragment");
      ids.push(row);
      last = row.workspace;
    }
    ids.sort((a, b) => a.rowid - b.rowid);
    let allowance = 32;
    for (const { workspace: id } of ids) {
      if (allowance) allowance -= this.advance(id, allowance).count;
      const meta = this.read(id, -1);
      const state = JSON.parse(meta) as WorkspaceState;
      const hot: Saved["hot"] = new Map();
      for (const item of this.select(
        id,
        "active=1",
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
          "nonsystem=1",
          "json_extract(CAST(data AS TEXT),'$.kind')!='system'",
          [],
          (m) => m.kind !== "system",
          false,
        ).next().value;
        if (first) hot.set(first.message.id, first);
        let count = 0;
        for (const item of this.select(
          id,
          "lead=1",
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
      if (!registry.has(device))
        registry.set(device, new RemoteHost(device, device, undefined, () => {}));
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
            "context_agent=?",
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

  patchPluginMessage(id: string, key: string, widget: Widget) {
    const item = this.find(id, key);
    if (!item?.message.widget || item.message.widget.id !== widget.id)
      throw Error("Widget card unavailable");
    this.state.storage.transactionSync(() =>
      this.write(id, item.position, JSON.stringify({ ...item.message, widget })),
    );
    this.checkCapacity();
  }

  private write(id: string, position: number, value: string) {
    const sql = this.state.storage.sql;
    const bytes = Buffer.from(value);
    let part = 0;
    for (let start = 0; start < bytes.length; start += chunk)
      sql.exec(
        `INSERT INTO history VALUES (?,?,?,?) ON CONFLICT(workspace,position,part) DO UPDATE SET data=excluded.data WHERE history.data<>excluded.data`,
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

  save(w: Workspace, commit?: () => void) {
    const previous = this.previous.get(w.id);
    const { messages, ...state } = w.getState({ includeRetryImages: true });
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
    let changed = previous?.meta !== meta;
    try {
      this.state.storage.transactionSync(() => {
        if (!previous) this.catalog.initialize(w.id);
        if (changed) this.write(w.id, -1, meta);
        if (messages) {
          const removed = new Set(previous?.hot.keys());
          for (const [i, m] of messages.entries()) {
            const old = previous?.hot.get(m.id);
            removed.delete(m.id);
            const position = old?.position ?? next++;
            if (!old || dirty.has(m.id) || old.steering !== m.steering) {
              this.write(w.id, position, JSON.stringify(m));
              this.catalog.put(w.id, position, m);
              changed = true;
            }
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
          if (removed.size) changed = true;
          for (const key of removed) {
            this.catalog.remove(w.id, previous!.hot.get(key)!.position, key);
            this.state.storage.sql.exec(
              "DELETE FROM history WHERE workspace=? AND position=?",
              w.id,
              previous!.hot.get(key)!.position,
            );
          }
        }
        commit?.();
      });
      if (messages) w.messages = messages.filter((m) => hot.has(m.id));
      this.previous.set(w.id, { meta, hot, next });
    } catch {
      this.state.abort("Failed to persist workspace");
    }
    if (changed || commit) this.checkCapacity();
  }

  delete(id: string, commit?: () => void) {
    const usage = this.usage();
    this.state.storage.transactionSync(() => {
      this.state.storage.sql.exec("DELETE FROM history WHERE workspace=?", id);
      this.catalog.delete(id);
      usage.delete(id);
      commit?.();
    });
    this.previous.delete(id);
    this.checkCapacity();
  }

  listActiveNodes(): RegisteredNodeRecord[] {
    return this.state.storage.sql
      .exec<{ id: string; label: string | null; created_at: number }>(
        "SELECT id, label, created_at FROM registered_nodes WHERE revoked_at IS NULL ORDER BY created_at ASC, id ASC",
      )
      .toArray()
      .map((row) => ({ id: row.id, label: row.label, createdAt: row.created_at }));
  }

  activeNodeHash(id: string): string | undefined {
    return this.state.storage.sql
      .exec<{ token_hash: string }>(
        "SELECT token_hash FROM registered_nodes WHERE id=? AND revoked_at IS NULL",
        id,
      )
      .toArray()[0]?.token_hash;
  }

  registerNode(id: string, tokenHash: string, label: string | null, createdAt: number): boolean {
    let registered = false;
    this.state.storage.transactionSync(() => {
      const existing = this.state.storage.sql
        .exec<{ revoked_at: number | null }>(
          "SELECT revoked_at FROM registered_nodes WHERE id=?",
          id,
        )
        .toArray()[0];
      if (existing && existing.revoked_at === null) return;
      this.state.storage.sql.exec(
        `INSERT INTO registered_nodes (id, token_hash, label, created_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           token_hash=excluded.token_hash,
           label=excluded.label,
           created_at=excluded.created_at,
           revoked_at=NULL`,
        id,
        tokenHash,
        label,
        createdAt,
      );
      registered = true;
    });
    if (registered) this.checkCapacity();
    return registered;
  }

  revokeNode(id: string, revokedAt: number): boolean {
    let revoked = false;
    this.state.storage.transactionSync(() => {
      const existing = this.state.storage.sql
        .exec<{ id: string }>(
          "SELECT id FROM registered_nodes WHERE id=? AND revoked_at IS NULL",
          id,
        )
        .toArray()[0];
      if (!existing) return;
      this.state.storage.sql.exec(
        "UPDATE registered_nodes SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
        revokedAt,
        id,
      );
      revoked = true;
    });
    if (revoked) this.checkCapacity();
    return revoked;
  }
}
