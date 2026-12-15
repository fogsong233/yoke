import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { prepareDatabase, makePrivate } from "../../node/platform/private-files";
import { sqlCache, type PageCache } from "../core/cache";

export function diskCache(base: string): PageCache {
  const file = join(base, ".agent-team", "cache", "portable.db");
  prepareDatabase(file);
  const db = new DatabaseSync(file);
  try {
    makePrivate(file);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;");
    return sqlCache({
      exec(sql, ...values) {
        const stmt = db.prepare(sql);
        if (stmt.columns().length) return stmt.iterate(...values);
        stmt.run(...values);
        return [];
      },
      transaction(write) {
        db.exec("BEGIN IMMEDIATE");
        try {
          write();
          db.exec("COMMIT");
        } catch (error) {
          if (db.isTransaction) db.exec("ROLLBACK");
          throw error;
        }
      },
      close() {
        db.close();
      },
    });
  } catch (error) {
    db.close();
    throw error;
  }
}
