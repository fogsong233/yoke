import type { SessionRow, SqlResult, SqlValue } from "../service/src/workspace/history-index";
import { entriesOf, type Entry } from "../service/src/workspace/history-entries";
import type { Store } from "./store";

type Row = Record<string, SqlValue>;
type Field = { key: string; name: string; op?: string; distinct?: boolean };
const tables = new Map([
  ["sessions", "id name cwd project role created_at last_active archived_at"],
  ["messages", "session id ts kind status"],
  ["entries", "id session message ts kind role tool depth lines call duration_ms text"],
]);
const unsupported = () =>
  Error(
    "Unsupported hosted SELECT. Use one history table, named columns, simple AND filters, grouping and ordering.",
  );
const tooLarge = () =>
  Error("History query budget exceeded. Narrow the scope or reduce the result.");
function compare(a: SqlValue, b: SqlValue) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a !== typeof b) return typeof a === "number" ? -1 : 1;
  return a < b ? -1 : 1;
}

function parse(query: string) {
  if (query.length > 4096) throw tooLarge();
  const tokens: string[] = [];
  const lexer = /\s+|'(?:''|[^'])*'|[a-zA-Z_][a-zA-Z_0-9]*|-?\d+(?:\.\d+)?|<=|>=|<>|!=|[=<>*,();]/y;
  while (lexer.lastIndex < query.length) {
    const token = lexer.exec(query)?.[0];
    if (!token) throw unsupported();
    if (!/^\s/.test(token)) tokens.push(token.startsWith("'") ? token : token.toLowerCase());
    if (tokens.length > 256) throw tooLarge();
  }
  let pos = 0;
  const take = () => tokens[pos++] ?? "";
  const eat = (word: string) => {
    if (tokens[pos] !== word) return false;
    pos++;
    return true;
  };
  const need = (word: string) => {
    if (!eat(word)) throw unsupported();
  };
  const name = () => {
    const s = take();
    if (
      s.length > 64 ||
      !/^[a-z_][a-z0-9_]*$/.test(s) ||
      Object.hasOwn(Object.prototype, s) ||
      s === "prototype"
    )
      throw unsupported();
    return s;
  };
  const number = () => {
    const n = take();
    if (!/^\d+$/.test(n) || !Number.isSafeInteger(Number(n))) throw unsupported();
    return Number(n);
  };
  need("select");
  let fields: Field[] = [];
  do {
    let key = eat("*") ? "*" : name(),
      label = key;
    let op: string | undefined,
      distinct = false;
    if (eat("(")) {
      op = key;
      if (!["min", "max", "sum", "avg", "count"].includes(op)) throw unsupported();
      distinct = eat("distinct");
      key = op === "count" && !distinct && eat("*") ? "*" : name();
      need(")");
      label = op + "(" + (distinct ? "distinct " : "") + key + ")";
    }
    if (eat("as") || (tokens[pos] !== "from" && tokens[pos] !== ",")) label = name();
    fields.push({ key, name: label, op, distinct });
  } while (eat(","));
  need("from");
  const table = name();
  const columns = tables.get(table)?.split(" ");
  if (!columns) throw unsupported();
  const known = (key: string) => {
    if (!columns.includes(key)) throw unsupported();
    return key;
  };
  if (
    fields.length === 1 &&
    fields[0].key === "*" &&
    !fields[0].op &&
    table === "sessions" &&
    fields[0].name === "*"
  )
    fields = columns.map((key) => ({ key, name: key }));
  if (fields.length > 16 || new Set(fields.map((f) => f.name)).size !== fields.length)
    throw unsupported();
  for (const f of fields) if (f.op !== "count" || f.key !== "*") known(f.key);
  const filters: Array<(r: Row) => boolean> = [];
  let session: string | undefined;
  if (eat("where"))
    do {
      const key = known(name());
      if (eat("is")) {
        const neg = eat("not");
        need("null");
        filters.push((row) => (row[key] === null) !== neg);
      } else {
        const op = take();
        if (!["=", "!=", "<>", ">", ">=", "<", "<="].includes(op)) throw unsupported();
        const raw = take();
        const value = raw.startsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : Number(raw);
        if (
          !raw ||
          (typeof value === "number" &&
            (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER))
        )
          throw unsupported();
        if (op === "=" && key === "session" && typeof value === "string") session = value;
        filters.push((row) => {
          const a = row[key];
          if (a === null) return false;
          const diff = compare(a, value);
          switch (op) {
            case "=":
              return diff === 0;
            case "!=":
            case "<>":
              return diff !== 0;
            case ">":
              return diff > 0;
            case ">=":
              return diff >= 0;
            case "<":
              return diff < 0;
            default:
              return diff <= 0;
          }
        });
      }
    } while (eat("and"));
  const groups: string[] = [];
  if (eat("group")) {
    need("by");
    do groups.push(known(name()));
    while (eat(","));
  }
  const aggregate = groups.length > 0 || fields.some((f) => f.op);
  if (aggregate && fields.some((f) => !f.op && !groups.includes(f.key))) throw unsupported();
  const order: { key: string; dir: number }[] = [];
  if (eat("order")) {
    need("by");
    do {
      let key: string;
      if (/^\d+$/.test(tokens[pos] ?? "")) {
        const field = fields[number() - 1];
        if (!field) throw unsupported();
        key = field.name;
      } else {
        key = name();
        if (eat("(")) {
          const distinct = eat("distinct");
          const arg = eat("*") ? "*" : name();
          need(")");
          const field = fields.find(
            (f) => f.op === key && f.key === arg && f.distinct === distinct,
          );
          if (!field) throw unsupported();
          key = field.name;
        }
      }
      if (!fields.some((f) => f.name === key) && (aggregate || !columns.includes(key)))
        throw unsupported();
      const desc = eat("desc");
      if (!desc) eat("asc");
      order.push({ key, dir: desc ? -1 : 1 });
    } while (eat(","));
  }
  if (filters.length > 12 || groups.length > 4 || order.length > 4) throw tooLarge();
  const limit = eat("limit") ? number() : Infinity;
  const offset = limit !== Infinity && eat("offset") ? number() : 0;
  eat(";");
  if (pos !== tokens.length) throw unsupported();
  return { table, fields, filters, groups, order, limit, offset, aggregate, session };
}

function reduce(field: Field, rows: Row[]): SqlValue {
  const { op, key } = field;
  if (!op) return rows[0][key];
  if (key === "*") return rows.length;
  let values = rows.map((row) => row[key]).filter((v) => v !== null);
  if (field.distinct) values = [...new Set(values)];
  if (op === "count") return values.length;
  if (!values.length) return null;
  if (op === "min" || op === "max")
    return values.reduce((a, b) => (compare(a, b) * (op === "max" ? 1 : -1) > 0 ? a : b));
  let total = 0;
  for (const value of values) {
    if (typeof value !== "number")
      throw Error("Hosted SELECT sums and averages require numeric values.");
    total += value;
  }
  if (!Number.isFinite(total) || Math.abs(total) > Number.MAX_SAFE_INTEGER) throw tooLarge();
  return op === "avg" ? total / values.length : total;
}

export function queryHistory(
  query: string,
  sessions: SessionRow[],
  maxRows: number,
  store: Store,
  entryId: (session: string, message: string, e: Entry, index: number) => number,
): SqlResult {
  const { table, fields, filters, groups, order, limit, offset, aggregate, session } = parse(query);
  const columns = fields.map((f) => f.name);
  const cap = Number.isSafeInteger(maxRows) ? Math.min(200, Math.max(1, maxRows)) : 200;
  if (limit === 0) return { columns, rows: [], truncated: false };
  let remaining = 16 * 1024 * 1024,
    steps = 30000;
  function spend(bytes: number) {
    remaining -= bytes;
    if (--steps < 0 || remaining < 0) throw tooLarge();
  }
  function* source(): Generator<Row> {
    for (const s of sessions) {
      if (session !== undefined && s.id !== session) continue;
      spend(Buffer.byteLength(JSON.stringify(s)));
      if (table === "sessions") {
        yield { ...s };
        continue;
      }
      for (const m of store.messages(s.id)) {
        spend(Buffer.byteLength(JSON.stringify(m)));
        if (table === "messages") {
          yield { session: s.id, id: m.id, kind: m.kind, status: m.status, ts: m.timestamp };
          continue;
        }
        const entries = entriesOf(m);
        for (const [index, e] of entries.entries()) {
          spend(0);
          yield {
            id: entryId(s.id, m.id, e, index),
            session: s.id,
            message: m.id,
            kind: e.kind,
            role: e.role,
            tool: e.tool,
            ts: m.timestamp,
            depth: e.depth,
            lines: lineCount(e.text),
            call: e.call == null ? null : entryId(s.id, m.id, entries[e.call], e.call),
            duration_ms: e.durationMs ?? null,
            text: e.text,
          };
        }
      }
    }
  }
  const collected: Row[] = [];
  const buckets = new Map<string, Row[]>();
  if (aggregate && !groups.length) buckets.set("[]", []);
  const selected = new Set(columns);
  function push(rows: Row[]) {
    const row: Row = Object.fromEntries(fields.map((f) => [f.name, reduce(f, rows)]));
    for (const { key } of order) if (!selected.has(key)) row[key] = rows[0][key];
    collected.push(row);
  }
  for (const row of source()) {
    if (!filters.every((test) => test(row))) continue;
    if (aggregate) {
      if (
        groups.some((g) => {
          const value = row[g];
          return typeof value === "string" && value.length > 4096;
        })
      )
        throw tooLarge();
      const key = JSON.stringify(groups.map((g) => row[g]));
      if (key.length > 4096) throw tooLarge();
      let bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= 2000) throw tooLarge();
        bucket = [];
        buckets.set(key, bucket);
      }
      bucket.push(row);
    } else {
      push([row]);
      if (!order.length && collected.length >= offset + Math.min(cap + 1, limit)) break;
    }
  }
  for (const bucket of buckets.values()) push(bucket);
  if (order.length)
    collected.sort((a, b) => {
      for (const { key, dir } of order) {
        const diff = compare(a[key], b[key]);
        if (diff) return diff * dir;
      }
      return 0;
    });
  const rows = collected.slice(offset, offset + Math.min(limit, cap));
  for (const row of rows) for (const { key } of order) if (!selected.has(key)) delete row[key];
  let bytes = 2;
  for (const row of rows)
    for (const key of columns) {
      const value = row[key];
      if (typeof value === "string" && value.length > 1024 * 1024) throw tooLarge();
      bytes += key.length + 4 + Buffer.byteLength(JSON.stringify(value));
      if (bytes > 1024 * 1024) throw tooLarge();
    }
  return { columns, rows, truncated: limit > cap && collected.length > offset + cap };
}

export function lineCount(text: string) {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++;
  return n;
}
