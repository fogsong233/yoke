import { expect } from "vitest";
import { fixture, send, wait, agentMessages } from "../fixture";
export default fixture({
  description: "streams one answer and pairs the panel tool with its result",
  steps: [send("Call the panel tool ping once, then reply with just its answer."), wait("result")],
  tools: [
    {
      name: "ping",
      description: "Return a greeting",
      inputSchema: { type: "object", properties: {} },
      reply: "PONG",
    },
  ],
  verify(r) {
    expect(r.telemetry).toHaveLength(1);
    expect(r.telemetry[0].usage[0]).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      completeness: "unavailable",
    });
    expect(agentMessages(r)[0].content.trim()).toBe("PONG");
    expect(r.events.some((e) => e.toolName === "mcp__panel__ping")).toBe(true);
    expect(r.events.some((e) => e.kind === "tool_result" && e.content === "PONG")).toBe(true);
    expect(r.events.find((e) => e.kind === "tool_result" && e.content === "PONG")?.durationMs).toBe(
      234,
    );
    expect(r.sessions[0].sessionId).toBeTruthy();
  },
});
