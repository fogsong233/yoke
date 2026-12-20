import type { EntryKind } from "./history-entries";

export interface SearchQuery {
  // Every one must be in the entry: substrings (spaces allowed), any case
  // unless caseSensitive.
  terms: string[];
  // A JavaScript regular expression the entry must match (^ and $ at lines).
  regex?: string;
  caseSensitive?: boolean;
  kinds?: EntryKind[];
  // A tool's name, or the end of one after "__" (an MCP tool's).
  tool?: string;
  // Only outputs whose call holds this text (the command, the path).
  call?: string;
  sessions?: string[];
  message?: string;
  since?: number;
  until?: number;
  depth?: "main" | "subagents";
  limit: number;
  offset?: number;
  // Matching lines shown per hit, and lines of context around each.
  lines?: number;
  context?: number;
}

export interface EntryInfo {
  entry: number;
  session: string;
  message: string;
  ts: number;
  kind: EntryKind;
  role: string | null;
  tool: string | null;
  depth: number;
  lineCount: number;
}

export interface Hit extends EntryInfo {
  // `match` false: a line of context, or of an entry listed without words.
  lines: Array<{ n: number; text: string; match: boolean }>;
  // Matching lines not shown (lines, for an entry listed without words).
  moreLines: number;
  // For a tool's output: the call it answered.
  call?: { entry: number; head: string };
}

export interface SearchResult {
  hits: Hit[];
  more: boolean;
  // Messages not indexed yet, while the index catches up.
  pending: number;
  // Nothing found in the kinds asked for: how many entries of the other
  // kinds would match.
  elsewhere?: Partial<Record<EntryKind, number>>;
  // Nothing found for a tool: the tools used where it looked.
  tools?: string[];
}

export interface EntryText extends EntryInfo {
  from: number;
  lines: string[];
}

export interface SessionRow {
  id: string;
  name: string;
  cwd: string;
  project: string | null;
  role: string | null;
  created_at: number;
  last_active: number;
  archived_at: number | null;
}

export type SqlValue = string | number | null;

export interface SqlResult {
  columns: string[];
  // Blobs as "<n bytes>", big integers as numbers: plain JSON.
  rows: Array<Record<string, SqlValue>>;
  truncated: boolean;
}

export interface SearchHit {
  workspaceId: string;
  workspaceName: string;
  messageId: string;
  timestamp: number;
  snippet: string;
}

export interface HistoryAccess {
  search(query: SearchQuery): Promise<SearchResult>;
  read(entry: number, from: number, count: number, fromChar?: number): Promise<EntryText | null>;
  entries(session: string, messages: string[]): Promise<Array<EntryInfo & { head: string }>>;
  sql(query: string, sessions: SessionRow[], maxRows: number): Promise<SqlResult>;
}
