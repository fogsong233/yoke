import readline from "node:readline";
import fs from "node:fs";

const release = process.env.AVIONICS_FIXTURE_VERSION ?? "default";
const id = "fixture-session";
const write = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const reply = (request, result) => write({ id: request.id, result });
const update = (sessionUpdate, fields) =>
  write({
    method: "session/update",
    params: { sessionId: id, update: { sessionUpdate, ...fields } },
  });
let inFlight;
let timer;

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const { method, params } = request;
  if (process.env.AVIONICS_FIXTURE_LOG)
    fs.appendFileSync(process.env.AVIONICS_FIXTURE_LOG, JSON.stringify(request) + "\n");
  switch (method) {
    case "initialize":
      if (release === "silent") return;
      if (
        release === "broken" ||
        (release === "broken-in-session" && !process.cwd().endsWith("smoke"))
      ) {
        reply(request, { protocolVersion: 99 });
        return;
      }
      const initialize = () =>
        reply(request, {
          protocolVersion: 1,
          agentInfo: { version: release },
          agentCapabilities: {
            ...(process.env.AVIONICS_FIXTURE_NO_LOAD ? {} : { loadSession: true }),
            mcpCapabilities: { http: true },
          },
        });
      if (process.env.AVIONICS_FIXTURE_START_GATE) {
        const gate = setInterval(() => {
          if (!fs.existsSync(process.env.AVIONICS_FIXTURE_START_GATE)) return;
          clearInterval(gate);
          initialize();
        }, 15);
      } else initialize();
      return;
    case "session/load":
      update("agent_message_chunk", { content: { type: "text", text: "past text" } });
      reply(request, {});
      return;
    case "session/resume":
      if (process.env.AVIONICS_FIXTURE_LOST) {
        write({ id: request.id, error: { code: -32002, message: "Session not found" } });
        return;
      }
      if (process.env.AVIONICS_FIXTURE_RESUME_FAILS) {
        write({ id: request.id, error: { code: -32603, message: "failed to read session" } });
        return;
      }
      reply(request, { sessionId: id });
      return;
    case "session/new":
      reply(request, {
        sessionId: id,
        configOptions: [{ id: "model", category: "model", currentValue: "base" }],
      });
      return;
    case "session/set_config_option":
      reply(request, {});
      return;
    case "session/cancel":
      if (inFlight) {
        clearTimeout(timer);
        clearInterval(timer);
        reply(inFlight, { stopReason: "cancelled" });
        inFlight = undefined;
      }
      return;
    case "session/prompt": {
      const text = params.prompt[0].text;
      if (text === "proxy") {
        update("agent_message_chunk", {
          content: {
            type: "text",
            text: JSON.stringify([process.env.HTTPS_PROXY ?? null, process.env.NO_PROXY ?? null]),
          },
        });
        reply(request, { stopReason: "end_turn" });
        return;
      }
      update("agent_thought_chunk", { content: { type: "text", text: "thinking" } });
      update("agent_message_chunk", { content: { type: "text", text: release + ":" + text } });
      update("usage_update", { used: 20, size: 1000 });
      update("tool_call", { toolCallId: "t", title: "Read", status: "pending" });
      update("tool_call_update", { toolCallId: "t", status: "completed", rawOutput: "read" });
      if (text === "hold" || text === "slow") {
        inFlight = request;
        if (text === "slow") {
          timer = setInterval(() => {
            if (!fs.existsSync(process.env.AVIONICS_FIXTURE_GATE)) return;
            clearInterval(timer);
            reply(request, { stopReason: "end_turn" });
            inFlight = undefined;
          }, 15);
        }
        return;
      }
      reply(request, { stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2 } });
    }
  }
});
