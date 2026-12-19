import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { TestContext } from "node:test";

export function database(t?: TestContext) {
  const db = new DatabaseSync(":memory:");
  t?.after(() => db.close());
  const state = {
    storage: {
      sql: {
        exec(sql: string, ...args: SQLInputValue[]) {
          const statement = db.prepare(sql);
          if (!statement.columns().length) return statement.run(...args);
          const rows = statement.all(...args);
          return { toArray: () => rows, [Symbol.iterator]: () => rows.values() };
        },
      },
      transactionSync<T>(fn: () => T) {
        db.exec("SAVEPOINT atomic");
        try {
          const result = fn();
          db.exec("RELEASE atomic");
          return result;
        } catch (error) {
          db.exec("ROLLBACK TO atomic; RELEASE atomic");
          throw error;
        }
      },
    },
    abort(reason: string) {
      throw Error(reason);
    },
  } as unknown as DurableObjectState;
  return { db, state };
}
