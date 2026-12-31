import type { DatabaseSync } from "node:sqlite";
import { usageDelivery, type UsageDelivery } from "yoke-wire/protocol/usage";

export class UsageOutbox {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS usage_outbox (
      center TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(center, id)
    )`);
  }

  record(center: string, entry: UsageDelivery) {
    this.db
      .prepare("INSERT OR IGNORE INTO usage_outbox VALUES (?, ?, ?)")
      .run(center, entry.turn.id, JSON.stringify(entry));
  }

  first(center: string): UsageDelivery | undefined {
    const row = this.db
      .prepare("SELECT body FROM usage_outbox WHERE center = ? ORDER BY rowid LIMIT 1")
      .get(center) as { body: string } | undefined;
    return row && usageDelivery.parse(JSON.parse(row.body));
  }

  confirm(center: string, id: string) {
    this.db.prepare("DELETE FROM usage_outbox WHERE center = ? AND id = ?").run(center, id);
  }
}
