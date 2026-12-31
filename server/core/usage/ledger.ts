import {
  deviceUsagePricing,
  turnTelemetry,
  type DeviceUsagePricing,
  type FingerprintTarget,
  type FingerprintUpdate,
  type TurnTelemetry,
  type UsagePeriod,
  type UsageScope,
  type UsageResult,
} from "yoke-wire/protocol/usage";

const day = 24 * 60 * 60 * 1000;
export function usageWindow(period: UsagePeriod, now: number): UsageResult["window"] {
  const days = period === "today" ? 1 : period === "7d" ? 7 : 30;
  return {
    start: Math.max(0, Math.floor(now / day) * day - (days - 1) * day),
    end: now,
    interval: period === "today" ? "hour" : "day",
    zone: "UTC",
  };
}

export type UsageRow = TurnTelemetry &
  Pick<FingerprintUpdate, "workspaceId" | "agentId"> & {
    projectId: string | null;
    devicePricing?: DeviceUsagePricing;
  };
const storedTurn = turnTelemetry.extend({ devicePricing: deviceUsagePricing.optional() });
type Sql = (statement: string, ...args: (string | number | null)[]) => Iterable<unknown>;
type Row = { workspace: string; project: string | null; agent: string; body: string };

export class UsageLedger {
  constructor(private readonly sql: Sql) {
    sql(`CREATE TABLE IF NOT EXISTS usage_ledger (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, project TEXT,
      agent TEXT NOT NULL, model TEXT, timestamp INTEGER NOT NULL, body TEXT NOT NULL
    )`);
    sql("CREATE INDEX IF NOT EXISTS usage_ledger_time ON usage_ledger(timestamp, id)");
    sql("CREATE INDEX IF NOT EXISTS usage_ledger_project ON usage_ledger(project, timestamp)");
    sql(
      "CREATE INDEX IF NOT EXISTS usage_ledger_session ON usage_ledger(workspace, agent, timestamp)",
    );
    sql(
      "CREATE INDEX IF NOT EXISTS usage_ledger_model ON usage_ledger(workspace, agent, model, timestamp)",
    );
  }

  record(
    workspace: string,
    project: string | null,
    agent: string,
    turn: TurnTelemetry,
    devicePricing?: DeviceUsagePricing,
  ): boolean {
    const saved = this.sql(
      `INSERT INTO usage_ledger VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING RETURNING id`,
      turn.id,
      workspace,
      project,
      agent,
      turn.requestedModel,
      turn.timestamp,
      JSON.stringify({ ...turn, devicePricing }),
    );
    return Array.from(saved).length > 0;
  }

  private unpack(row: Row): UsageRow {
    return {
      ...storedTurn.parse(JSON.parse(row.body)),
      workspaceId: row.workspace,
      projectId: row.project,
      agentId: row.agent,
    };
  }

  read(
    scope: UsageScope,
    window: UsageResult["window"],
    visible?: ReadonlySet<string>,
  ): UsageRow[] {
    const parts = ["timestamp >= ?", "timestamp <= ?"];
    const args: (string | number)[] = [window.start, window.end];
    if (scope.kind === "session") {
      parts.push("workspace = ?");
      args.push(scope.workspaceId);
      if (scope.agentId) {
        parts.push("agent = ?");
        args.push(scope.agentId);
      }
    } else if (scope.kind === "project") {
      parts.push("project = ?");
      args.push(scope.projectId);
    }
    const rows = this.sql(
      "SELECT workspace, project, agent, body FROM usage_ledger WHERE " +
        parts.join(" AND ") +
        " ORDER BY timestamp DESC, id ASC",
      ...args,
    ) as Iterable<Row>;
    return Array.from(rows)
      .filter((row) => !visible || visible.has(row.workspace))
      .map((row) => this.unpack(row));
  }

  latest(
    { workspaceId, agentId }: FingerprintTarget,
    currentModel: string,
  ): FingerprintUpdate | null {
    const [row] = Array.from(
      this.sql(
        `SELECT workspace, project, agent, body FROM usage_ledger
       WHERE workspace = ? AND agent = ? AND model = ? ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
        workspaceId,
        agentId,
        currentModel,
      ) as Iterable<Row>,
    );
    if (!row) return null;
    return this.update(this.unpack(row));
  }

  update(turn: UsageRow): FingerprintUpdate {
    return {
      type: "fingerprint_passive",
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      model: turn.requestedModel,
      timestamp: turn.timestamp,
      evidence: turn.fingerprint,
    };
  }

  delete(workspaceId: string) {
    this.sql("DELETE FROM usage_ledger WHERE workspace = ?", workspaceId);
  }
}
