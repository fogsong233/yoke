import type { ToolInput } from "./session-state";

export function formatDelay(seconds: number): string {
  if (seconds >= 3600) return `${(seconds / 3600).toFixed(seconds % 3600 ? 1 : 0)}h`;
  if (seconds >= 60) return `${Math.round(seconds / 60)}m`;
  return `${seconds}s`;
}

export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function extractToolInput(block: Record<string, unknown>): ToolInput | undefined {
  const name = block.name as string;
  const input = block.input as Record<string, unknown> | undefined;
  if (!input) return undefined;

  if (name === "Edit" || name === "Write") {
    return {
      tool: name,
      file_path: input.file_path as string | undefined,
      old_string: input.old_string as string | undefined,
      new_string: input.new_string as string | undefined,
    };
  }
  if (name === "MultiEdit") {
    return {
      tool: "Edit",
      file_path: input.file_path as string | undefined,
    };
  }
  if (name === "NotebookEdit") {
    return {
      tool: "Edit",
      file_path: (input.notebook_path ?? input.file_path) as string | undefined,
    };
  }
  if (name === "Bash" && typeof input.command === "string" && input.command.trim()) {
    return {
      tool: "Bash",
      command: input.command,
    };
  }
  return undefined;
}

// tool_result content is a string or a list of blocks; text is shown, other
// blocks (an image the Read tool returned) as a placeholder, never inline.
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as Array<Record<string, unknown>>)
      .map((c) =>
        c.type === "text" ? (c.text as string) : `[${formatValue(c.type) || "content"}]`,
      )
      .join("\n");
  }
  return "";
}

// Card label for a non-agent background task ("local_bash" → "shell").
export function backgroundTaskLabel(taskType: string | undefined): string {
  switch (taskType) {
    case "local_bash":
      return "shell";
    case "local_monitor":
      return "monitor";
    case "local_workflow":
      return "workflow";
    default:
      return taskType?.replace(/^local_/, "") || "task";
  }
}

// Loosely typed SDK/tool-input fields: strings pass through, anything else
// is rendered as JSON rather than "[object Object]".
export function formatValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return JSON.stringify(v);
}

// A fence longer than any backtick run in the body, so a heredoc or a
// markdown file holding its own ``` cannot close it early.
export function fenced(body: string, lang = ""): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${body}\n${fence}`;
}

export function formatToolUse(block: Record<string, unknown>): string {
  const name = block.name as string;
  const input = block.input as Record<string, unknown> | undefined;

  if (!input) return `**${name}**`;

  switch (name) {
    case "Bash":
      return `**Bash**\n${fenced(formatValue(input.command), "bash")}`;

    case "Read":
      return `**Read** \`${formatValue(input.file_path)}\``;

    case "Write":
      return `**Write** \`${formatValue(input.file_path)}\`\n${fenced(formatValue(input.content))}`;

    case "Edit": {
      const old_str = formatValue(input.old_string ?? "");
      const new_str = formatValue(input.new_string ?? "");
      return `**Edit** \`${formatValue(input.file_path)}\`\n\`\`\`diff\n${old_str
        .split("\n")
        .map((l) => "- " + l)
        .join("\n")}\n${new_str
        .split("\n")
        .map((l) => "+ " + l)
        .join("\n")}\n\`\`\``;
    }

    case "Grep":
      return `**Grep** \`${formatValue(input.pattern)}\`${input.path ? ` in \`${formatValue(input.path)}\`` : ""}`;

    case "Glob":
      return `**Glob** \`${formatValue(input.pattern)}\``;

    case "Agent":
      return `**Agent** ${formatValue(input.prompt ?? "")}`;

    case "ScheduleWakeup": {
      if (input.stop) return "**ScheduleWakeup** stop — loop ended";
      const delay = Number(input.delaySeconds ?? 0);
      const when = formatDelay(delay);
      const reason = input.reason ? ` — ${input.reason as string}` : "";
      const prompt = input.prompt
        ? `\n\n> ${formatValue(input.prompt).replace(/\n/g, "\n> ")}`
        : "";
      return `**ScheduleWakeup** in ${when}${input.noop ? " (no change)" : ""}${reason}${prompt}`;
    }

    case "CronCreate":
      return `**CronCreate** \`${formatValue(input.cron ?? "")}\`${input.prompt ? ` — ${formatValue(input.prompt).slice(0, 120)}` : ""}`;

    default:
      return `**${name}**\n${fenced(JSON.stringify(input, null, 2), "json")}`;
  }
}
