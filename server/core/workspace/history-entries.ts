import type { StreamEvent } from "agent-team-wire/protocol/session";
import type { Message } from "./workspace";

export type EntryKind = "said" | "thinking" | "tool_call" | "tool_output" | "error" | "subagent";
export const ENTRY_KINDS: readonly EntryKind[] = [
  "said",
  "thinking",
  "tool_call",
  "tool_output",
  "error",
  "subagent",
];

export interface Entry {
  kind: EntryKind;
  // Who said it (said): user, agent, or subagent.
  role: string | null;
  tool: string | null;
  // 0 in the conversation itself, 1 and more inside subagents.
  depth: number;
  text: string;
  // A tool's output: where its call is among the message's entries.
  call?: number;
  // A tool call: from call to result; a subagent or background task: its
  // run. Only on records made since it was measured.
  durationMs?: number;
}

export function entriesOf(m: Message): Entry[] {
  const out: Entry[] = [];
  if (m.kind !== "system" && m.content.trim()) {
    out.push({ kind: "said", role: m.kind, tool: null, depth: 0, text: m.content });
  }
  walk(m.events ?? [], 0, out);
  return out;
}

function toolOf(e: StreamEvent): string | null {
  return e.toolName ?? /^\*\*([^*]+)\*\*/.exec(e.content)?.[1] ?? null;
}

// A call as its input, the command or the path first: the rendered form
// without its **Tool** heading, code fences and inline code marks (the tool
// is a column of its own). Its input is in the rendered form already.
function callText(content: string): string {
  const lines = content
    .replace(/^\*\*[^*\n]+\*\*[ \t]?/, "")
    .split("\n")
    .filter((l) => !/^\s*```[\w-]*\s*$/.test(l));
  while (lines.length && !lines[0].trim()) lines.shift();
  if (lines.length) lines[0] = lines[0].replace(/`([^`]*)`/g, "$1");
  return lines.join("\n");
}

// Terminal colours and cursor moves in command output.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function walk(events: StreamEvent[], depth: number, out: Entry[]): void {
  const tools = new Map<string, { tool: string | null; call: number }>();
  // Where the entry went, -1 for none.
  const add = (
    kind: EntryKind,
    text: string | undefined,
    tool: string | null = null,
    call = -1,
    durationMs?: number,
  ) => {
    if (!text?.trim()) return -1;
    out.push({
      kind,
      role: null,
      tool,
      depth,
      text,
      ...(call >= 0 && { call }),
      ...(durationMs != null && { durationMs }),
    });
    return out.length - 1;
  };
  for (const e of events) {
    // Old tool events may omit their body. The index can read them before
    // a workspace loads and normalizes its transcript.
    const content = typeof e.content === "string" ? e.content : "";
    switch (e.kind) {
      case "text":
        // In the conversation itself this is the message's own text.
        if (depth > 0 && content.trim()) {
          out.push({ kind: "said", role: "subagent", tool: null, depth, text: content });
        }
        break;
      case "thinking":
        add("thinking", e.content);
        break;
      case "tool_use": {
        const tool = toolOf(e);
        const call = add("tool_call", callText(content) || tool || "", tool, -1, e.durationMs);
        if (e.toolUseId) tools.set(e.toolUseId, { tool, call });
        add("tool_output", e.toolResult?.replace(ANSI, ""), tool, call);
        break;
      }
      case "tool_result": {
        // Only kept on its own when its call was not found.
        const of = e.toolUseId ? tools.get(e.toolUseId) : undefined;
        add("tool_output", content.replace(ANSI, ""), of?.tool ?? null, of?.call ?? -1);
        break;
      }
      case "error":
        add("error", e.content);
        break;
      case "subagent_start": {
        const sa = e.subagent;
        if (!sa) break;
        add(
          "subagent",
          [sa.description, sa.prompt, sa.summary].filter(Boolean).join("\n\n"),
          sa.agentType ?? null,
          -1,
          sa.durationMs,
        );
        walk(sa.events ?? [], depth + 1, out);
        break;
      }
    }
  }
}
