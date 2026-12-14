import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Message } from "../service/src/workspace/workspace";

type Pointer = { session: string; message: string; index: number; hash: string };

export class HistoryCatalog {
  private readonly sql;
  constructor(private state: DurableObjectState) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS history_catalog (
      workspace TEXT NOT NULL, position INTEGER NOT NULL, message TEXT NOT NULL,
      stamp INTEGER NOT NULL, active INTEGER NOT NULL, nonsystem INTEGER NOT NULL,
      lead INTEGER NOT NULL, context_agent TEXT, fields TEXT,
      PRIMARY KEY(workspace,position))`);
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_by_id ON history_catalog(workspace,message,position)",
    );
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_by_time ON history_catalog(workspace,stamp,position)",
    );
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_active ON history_catalog(workspace,position) WHERE active=1",
    );
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_lead ON history_catalog(workspace,position) WHERE lead=1",
    );
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_context ON history_catalog(workspace,context_agent,position) WHERE context_agent IS NOT NULL",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS history_progress(workspace TEXT PRIMARY KEY, cursor INTEGER NOT NULL)",
    );
    this.sql.exec(`CREATE TABLE IF NOT EXISTS history_refs (
      entry INTEGER PRIMARY KEY, workspace TEXT NOT NULL, message TEXT NOT NULL,
      ordinal INTEGER NOT NULL, hash TEXT NOT NULL)`);
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS history_ref_message ON history_refs(workspace,message)",
    );
  }

  private cursor(id: string) {
    return (
      this.sql
        .exec<{ cursor: number }>("SELECT cursor FROM history_progress WHERE workspace=?", id)
        .toArray()[0]?.cursor ?? 0
    );
  }
  ready(id: string) {
    return this.cursor(id) === -1;
  }

  private progress(id: string, next: number) {
    this.sql.exec("INSERT OR REPLACE INTO history_progress VALUES (?,?)", id, next);
  }
  initialize(id: string) {
    if (!this.sql.exec("SELECT 1 FROM history WHERE workspace=? LIMIT 1", id).toArray().length)
      this.progress(id, -1);
  }

  // A negative cursor certifies coverage. Until then every reader can use the source table.
  advance(id: string, load: (position: number) => Message, limit: number) {
    const cursor = this.cursor(id);
    if (cursor < 0 || !limit) return { ready: cursor < 0, count: 0 };
    const rows = this.sql
      .exec<{ position: number; size: number | null }>(
        `SELECT position,max(CASE WHEN part=0 THEN length(data) END) AS size
         FROM history WHERE workspace=? AND position>=? GROUP BY position ORDER BY position LIMIT ?`,
        id,
        cursor,
        limit + 1,
      )
      .toArray();
    let count = 0,
      bytes = 0;
    this.state.storage.transactionSync(() => {
      for (const row of rows) {
        if (row.size === null) throw Error("Missing history fragment");
        if (count === limit || (count && bytes + row.size > 512 * 1024)) break;
        this.put(id, row.position, load(row.position));
        bytes += row.size;
        count++;
      }
      this.progress(id, rows[count]?.position ?? -1);
    });
    return { ready: count === rows.length, count };
  }

  put(id: string, position: number, m: Message) {
    const fields =
      m.content.length <= 4096
        ? JSON.stringify([m.id, m.timestamp, m.kind, m.content, m.agentId, m.status])
        : null;
    this.sql.exec(
      `INSERT INTO history_catalog
    (workspace,position,message,stamp,active,nonsystem,lead,context_agent,fields)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace,position) DO UPDATE SET
      message=excluded.message, stamp=excluded.stamp, active=excluded.active,
      nonsystem=excluded.nonsystem, lead=excluded.lead,
      context_agent=excluded.context_agent, fields=excluded.fields
    WHERE (message,stamp,active,nonsystem,lead,context_agent,fields) IS NOT
      (excluded.message,excluded.stamp,excluded.active,excluded.nonsystem,excluded.lead,excluded.context_agent,excluded.fields)`,
      id,
      position,
      m.id,
      m.timestamp,
      Number(m.status === "streaming" || m.status === "queued" || !!m.steering),
      Number(m.kind !== "system"),
      Number(m.from?.role === "lead"),
      m.context ? m.agentId : null,
      fields && Buffer.byteLength(fields) <= 4096 ? fields : null,
    );
  }
  remove(id: string, position: number, message: string) {
    this.sql.exec("DELETE FROM history_catalog WHERE workspace=? AND position=?", id, position);
    this.sql.exec("DELETE FROM history_refs WHERE workspace=? AND message=?", id, message);
  }
  delete(id: string) {
    this.sql.exec("DELETE FROM history_catalog WHERE workspace=?", id);
    this.sql.exec("DELETE FROM history_progress WHERE workspace=?", id);
    this.sql.exec("DELETE FROM history_refs WHERE workspace=?", id);
  }

  pointer(entry: number): Pointer | undefined {
    const row = this.sql
      .exec<{ workspace: string; message: string; ordinal: number; hash: string }>(
        "SELECT workspace,message,ordinal,hash FROM history_refs WHERE entry=?",
        entry,
      )
      .toArray()[0];
    if (row)
      return { session: row.workspace, message: row.message, index: row.ordinal, hash: row.hash };
  }
  remember(entry: number, p: Pointer) {
    const prior = this.pointer(entry);
    if (prior) {
      if (
        prior.session !== p.session ||
        prior.message !== p.message ||
        prior.index !== p.index ||
        prior.hash !== p.hash
      )
        throw Error("Conflicting history entry reference");
      return false;
    }
    this.sql.exec(
      "INSERT INTO history_refs VALUES (?,?,?,?,?)",
      entry,
      p.session,
      p.message,
      p.index,
      p.hash,
    );
    return true;
  }
}
