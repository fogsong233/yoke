import type { DurableObjectState } from "@cloudflare/workers-types";
import { sqlCache, type PageCache } from "../service/src/server/core/cache";

export function hostedCache(state: DurableObjectState): PageCache {
  return sqlCache({
    exec: (sql, ...values) => state.storage.sql.exec(sql, ...values),
    transaction: (write) => state.storage.transactionSync(write),
  });
}
