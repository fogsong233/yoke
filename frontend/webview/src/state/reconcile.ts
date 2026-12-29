import type { Workspace } from "./useServer";

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}

function matches(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry: unknown, index) => matches(entry, b[index]));
  }
  if (!record(a) || !record(b)) return false;
  return (
    Object.keys(a).every((key) => matches(a[key], b[key])) &&
    Object.keys(b).every((key) => Object.hasOwn(a, key) || b[key] === undefined)
  );
}

export function reconcile<T>(previous: T, incoming: T): T {
  return matches(previous, incoming) ? previous : incoming;
}

export function reconcileRows<T>(
  previous: T[],
  incoming: T[],
  by: (row: T) => string,
  merge: (old: T, row: T) => T = reconcile,
): T[] {
  if (!previous.length) return incoming.length ? incoming : previous;
  const known = new Map(previous.map((row) => [by(row), row]));
  const rows = incoming.map((row) => {
    const old = known.get(by(row));
    return old ? merge(old, row) : row;
  });
  return previous.length === rows.length && rows.every((row, index) => row === previous[index])
    ? previous
    : rows;
}

export function updateRow<T extends { id: string }>(
  rows: T[],
  id: string,
  update: (row: T) => T,
): T[] {
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) return rows;
  const row = update(rows[index]);
  if (row === rows[index]) return rows;
  const next = rows.slice();
  next[index] = row;
  return next;
}

export function mergeWorkspace(old: Workspace, incoming: Workspace, reconnect: boolean) {
  const keepMessages =
    !reconnect || (old.messagesLoaded && !(incoming.archivedAt && !old.archivedAt));
  return reconcile(old, {
    ...incoming,
    seenTick: old.seenTick,
    agents: reconcileRows(old.agents, incoming.agents, (agent) => agent.id),
    ...(keepMessages && {
      messages: old.messages,
      messagesLoaded: old.messagesLoaded,
      hasMore: old.hasMore,
      loadingOlder: reconnect && old.loadingOlder ? false : old.loadingOlder,
      latestPageTick: old.latestPageTick,
      detailRequests: old.detailRequests,
    }),
  });
}
