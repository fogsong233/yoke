import type { PermissionPolicy } from "../../core/permissions/policy";
import { PluginStore } from "../../core/project/plugins";
import { prepareDatabase, makePrivate } from "../platform/private-files";
import { createHash } from "crypto";
import { DatabaseSync } from "node:sqlite";
import { SendReceipts } from "../../core/workspace/receipts";
import { NodeMessageStore, type PersistNodeMessage } from "../../core/workspace/node-sync";
import type { ContextUsage } from "yoke-wire/protocol/session";
import type { Message } from "../../core/workspace/workspace";
import { UsageLedger } from "../../core/usage/ledger";
import { UsageOutbox } from "./usage-outbox";

// Every workspace's messages, one row each, the Message as JSON. A save
// writes only the messages that changed: a long history is tens of
// megabytes. The search index (history-index.ts) is built from this file in
// a worker thread and can be deleted at any time; this one is the history
// itself.
export class HistoryDb {
  private db: DatabaseSync;
  private usageLedger?: UsageLedger;
  private outbox?: UsageOutbox;

  usageOutbox() {
    return (this.outbox ??= new UsageOutbox(this.db));
  }

  usage() {
    return (this.usageLedger ??= new UsageLedger((query, ...params) =>
      this.db.prepare(query).all(...params),
    ));
  }
  // Per workspace: the hash of each message as last written, and the next
  // position. Filled on first use from the file.
  private written = new Map<string, Map<string, string>>();
  private nextSeq = new Map<string, number>();

  constructor(readonly file: string) {
    prepareDatabase(file);
    this.db = new DatabaseSync(file);
    makePrivate(file);
    this.db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = normal;
      pragma busy_timeout = 5000;
      create table if not exists messages (
        session text not null,
        id text not null,
        seq integer not null,
        ts integer not null,
        kind text not null,
        status text not null,
        hash text not null,
        body text not null,
        primary key (session, id)
      );
      create index if not exists messages_order on messages (session, seq);
      create table if not exists permission_policy (
        id integer primary key check(id = 1), body text not null
      );
    `);
  }

  loadPermissions(): unknown {
    const row = this.db.prepare("SELECT body FROM permission_policy WHERE id=1").get() as
      { body: string } | undefined;
    return row && (JSON.parse(row.body) as unknown);
  }

  savePermissions({ revision, rules }: PermissionPolicy): void {
    this.db.exec("PRAGMA synchronous = FULL");
    try {
      this.db
        .prepare(
          "INSERT INTO permission_policy VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
        )
        .run(JSON.stringify({ revision, rules }));
    } finally {
      this.db.exec("PRAGMA synchronous = NORMAL");
    }
  }

  private pluginData?: PluginStore;
  plugins() {
    return (this.pluginData ??= new PluginStore((query, ...params) =>
      this.db.prepare(query).all(...params),
    ));
  }

  private receipts?: SendReceipts;
  private nodeMessages?: NodeMessageStore;
  recordNodeMessage: PersistNodeMessage = (host, message) => {
    this.db.exec("PRAGMA synchronous = FULL");
    try {
      const store = (this.nodeMessages ??= new NodeMessageStore((query, ...params) =>
        this.db.prepare(query).all(...params),
      ));
      store.record(host, message);
    } finally {
      this.db.exec("PRAGMA synchronous = NORMAL");
    }
  };

  sendReceipts(): SendReceipts {
    return (this.receipts ??= new SendReceipts({
      exec: (query, ...args) => {
        const rows = this.db.prepare(query).all(...args);
        return { toArray: () => rows };
      },
    }));
  }

  // Steering messages are queued until acknowledged. Check the persisted
  // envelope before loading a transcript for crash/queue recovery.
  dormantAt(session: string, before: number): number | undefined {
    const last = this.db
      .prepare("select ts from messages where session = ? order by seq desc limit 1")
      .get(session) as { ts: number } | undefined;
    if (!last || last.ts > before) return;
    const recover = this.db
      .prepare(
        "select 1 from messages where session = ? and (kind = '' or status in ('queued', 'streaming')) limit 1",
      )
      .get(session);
    return recover ? undefined : last.ts;
  }

  lastContext(session: string, agent: string): ContextUsage | null {
    const row = this.db
      .prepare(
        `select json_extract(body, '$.context') as context from messages
         where session = ? and kind = 'agent'
           and json_extract(body, '$.agentId') = ?
           and json_extract(body, '$.context') is not null
         order by seq desc limit 1`,
      )
      .get(session, agent) as { context: string } | undefined;
    return row ? (JSON.parse(row.context) as ContextUsage) : null;
  }

  // Throws when a row cannot be parsed: an empty list would be saved over it.
  load(session: string): Message[] {
    const rows = this.db
      .prepare("select body, hash, seq from messages where session = ? order by seq")
      .iterate(session) as Iterable<{ body: string; hash: string; seq: number }>;
    const messages: Message[] = [];
    const written = new Map<string, string>();
    let nextSeq = 0;
    for (const row of rows) {
      const message = JSON.parse(row.body) as Message;
      messages.push(message);
      written.set(message.id, row.hash);
      nextSeq = row.seq + 1;
    }
    this.written.set(session, written);
    this.nextSeq.set(session, nextSeq);
    return messages;
  }

  page(session: string, before: number, limit: number): { messages: Message[]; hasMore: boolean } {
    const older = (
      before === Infinity
        ? this.db
            .prepare("select body from messages where session = ? order by seq desc limit ?")
            .all(session, limit + 1)
        : this.db
            .prepare(
              "select body from messages where session = ? and ts < ? order by seq desc limit ?",
            )
            .all(session, before, limit + 1)
    ) as Array<{ body: string }>;
    const hasMore = older.length > limit;
    if (hasMore) older.pop();
    older.reverse();
    if (before !== Infinity) {
      const tied = this.db
        .prepare("select body from messages where session = ? and ts = ? order by seq")
        .iterate(session, before) as Iterable<{ body: string }>;
      for (const row of tied) older.push(row);
    }
    return { messages: older.map((r) => JSON.parse(r.body) as Message), hasMore };
  }

  message(session: string, id: string): Message | undefined {
    const row = this.db
      .prepare("select body from messages where session = ? and id = ?")
      .get(session, id) as { body: string } | undefined;
    return row && (JSON.parse(row.body) as Message);
  }

  lastReply(session: string): Message | undefined {
    const row = this.db
      .prepare(
        "select body from messages where session = ? and kind = 'agent' order by seq desc limit 1",
      )
      .get(session) as { body: string } | undefined;
    return row && (JSON.parse(row.body) as Message);
  }

  // Writes the messages in `changed` (every one, compared by content, for
  // "all"), the new ones, and drops the ones no longer listed. True when
  // anything was written.
  save(
    session: string,
    messages: Message[],
    changed: ReadonlySet<string> | "all",
    accept?: Message,
  ): boolean {
    const written = this.writtenOf(session);
    let seq = this.nextSeq.get(session) ?? 0;
    const insert = this.db.prepare(
      "insert into messages (session, id, seq, ts, kind, status, hash, body) values (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const update = this.db.prepare(
      "update messages set ts = ?, kind = ?, status = ?, hash = ?, body = ? where session = ? and id = ?",
    );
    const remove = this.db.prepare("delete from messages where session = ? and id = ?");
    let wrote = false;
    this.db.exec("begin immediate");
    try {
      for (const m of messages) {
        const had = written.get(m.id);
        if (had !== undefined && changed !== "all" && !changed.has(m.id)) continue;
        const body = JSON.stringify(m);
        const hash = createHash("sha1").update(body).digest("base64");
        if (had === hash) continue;
        if (had === undefined) {
          insert.run(session, m.id, seq++, m.timestamp, m.kind, m.status, hash, body);
        } else {
          update.run(m.timestamp, m.kind, m.status, hash, body, session, m.id);
        }
        written.set(m.id, hash);
        wrote = true;
      }
      if (written.size > messages.length || wrote) {
        const listed = new Set(messages.map((m) => m.id));
        for (const id of [...written.keys()]) {
          if (listed.has(id)) continue;
          remove.run(session, id);
          written.delete(id);
          wrote = true;
        }
      }
      if (accept) this.sendReceipts().record(accept);
      this.db.exec("commit");
    } catch (e) {
      // What is cached may no longer match the file; SQLite may have rolled
      // back already (a full disk does).
      this.written.delete(session);
      this.nextSeq.delete(session);
      if (this.db.isTransaction) this.db.exec("rollback");
      throw e;
    }
    this.nextSeq.set(session, seq);
    return wrote;
  }

  delete(session: string): void {
    this.usage().delete(session);
    this.db.prepare("delete from messages where session = ?").run(session);
    this.receipts?.delete(session);
    this.release(session);
  }

  release(session: string): void {
    this.written.delete(session);
    this.nextSeq.delete(session);
  }

  // Everything in the file itself, none left in its -wal: a copy of
  // history.db alone is then the whole history.
  checkpoint(): void {
    this.db.exec("pragma wal_checkpoint(truncate)");
  }

  close(): void {
    this.checkpoint();
    this.db.close();
  }

  private writtenOf(session: string): Map<string, string> {
    let written = this.written.get(session);
    if (!written) {
      const rows = this.db
        .prepare("select id, hash, seq from messages where session = ?")
        .all(session) as Array<{ id: string; hash: string; seq: number }>;
      written = new Map(rows.map((r) => [r.id, r.hash]));
      this.written.set(session, written);
      this.nextSeq.set(
        session,
        rows.reduce((n, r) => Math.max(n, r.seq + 1), 0),
      );
    }
    return written;
  }
}
