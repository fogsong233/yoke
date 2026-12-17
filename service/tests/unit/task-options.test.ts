import { describe, expect, it } from "vitest";
import { taskOptions } from "../../src/node/session/task-options";

describe("temporary conversation", () => {
  it("keeps the selected model and thread without inheriting project permissions", async () => {
    const options = taskOptions(
      {
        cwd: "/repo",
        model: "claude",
        resume: "original",
        tools: ["Read", "Bash"],
        additionalDirectories: ["/other"],
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        mcpServers: { panel: { command: "/pretend" } },
        allowedTools: ["mcp__panel__*"],
        pathToClaudeCodeExecutable: "/old/cli",
        settingSources: ["project", "user"],
        systemPrompt: "old project instructions",
      },
      "/chat",
    );
    expect(options).toMatchObject({
      cwd: "/chat",
      model: "claude",
      resume: "original",
      tools: [],
      skills: [],
      plugins: [],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      verbatimPrompts: true,
      settingSources: [],
      settings: { disableAllHooks: true, autoMemoryEnabled: false },
    });
    expect(options.mcpServers).toEqual({});
    expect(JSON.stringify(options)).not.toMatch(
      /pretend|repo|other\/|old project|panel|bypass|old\/cli/,
    );
    expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(options).not.toHaveProperty("additionalDirectories");
    expect(options).not.toHaveProperty("allowedTools");
    expect(
      await options.canUseTool!(
        "Read",
        {},
        { signal: new AbortController().signal, toolUseID: "x", requestId: "r" },
      ),
    ).toMatchObject({ behavior: "deny" });
  });
});
