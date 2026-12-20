import type { Options } from "@anthropic-ai/claude-agent-sdk";
export type { Options as ClaudeOptions } from "@anthropic-ai/claude-agent-sdk";

export function restrictedOptions(base: Options, cwd: string, names: string[] = []): Options {
  const panel = base.mcpServers?.panel;
  const allowedTools = names.map((name) => "mcp__panel__" + name);
  const project = !!panel && allowedTools.length > 0;
  return {
    cwd,
    model: base.model,
    effort: base.effort,
    thinking: base.thinking,
    resume: base.resume,
    abortController: base.abortController,
    env: base.env,
    includePartialMessages: true,
    systemPrompt: project
      ? "Work with the user in this conversation. Only use the explicitly provided panel tools. You cannot access device files or a terminal."
      : "Answer the user in this conversation. You have no access to files, terminals, other agents or devices.",
    tools: [],
    skills: [],
    plugins: [],
    mcpServers: project ? { panel } : {},
    ...(project && { allowedTools }),
    strictMcpConfig: true,
    settingSources: [],
    settings: { disableAllHooks: true, autoMemoryEnabled: false },
    verbatimPrompts: true,
    permissionMode: "dontAsk",
    ...(!project && {
      canUseTool: () =>
        Promise.resolve({
          behavior: "deny" as const,
          message: "Tools are disabled for this conversation.",
        }),
    }),
  };
}
