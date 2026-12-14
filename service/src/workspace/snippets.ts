import type { Hit } from "./history-index";
import type { SearchHit } from "./history-service";
const SNIPPET_BEFORE = 24;
const SNIPPET_AFTER = 56;
export function snippets(hits: Hit[], names: Map<string, string>, terms: string[]): SearchHit[] {
  return hits.map((h) => {
    const line = h.lines[0]?.text ?? "";
    const lower = line.toLowerCase();
    const at = Math.min(
      ...terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0),
      line.length,
    );
    const start = Math.max(0, at - SNIPPET_BEFORE);
    const end = Math.min(line.length, at + SNIPPET_AFTER);
    return {
      workspaceId: h.session,
      workspaceName: names.get(h.session) ?? h.session,
      messageId: h.message,
      timestamp: h.ts,
      snippet: `${start > 0 ? "..." : ""}${line.slice(start, end)}${end < line.length ? "..." : ""}`,
    };
  });
}
