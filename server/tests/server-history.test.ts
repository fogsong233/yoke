// The real Server in-process saving histories into history.db: what a save
// writes, the full compare before a history leaves memory, a restart's
// interrupted turn, and the sidebar's search over it. The Claude SDK is a
// fake that never yields, so no CLI is spawned.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createHash, randomUUID } from "crypto";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import WebSocket from "ws";
import type { AgentState, Message, WorkspaceState } from "../core/workspace/workspace";
import { usageClientReply } from "yoke-wire/protocol/usage";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

vi.mock("../../node/src/quota", () => ({
  QuotaMonitor: class {
    entries = [];
    refreshIfStale() {}
    invalidate() {}
  },
}));

import { Server } from "../../scripts/local-center";
import { ClaudeSession } from "../../node/src/session/claude";
import { HistoryDb } from "../local/workspace/history-db";
import { historyFile } from "../local/workspace/state";
import { GitScanner } from "../local/repo/scanner";
import * as git from "../local/repo/git";

const ENV_KEYS = ["HOME", "https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"];
let savedEnv: Record<string, string | undefined>;
const bases: string[] = [];

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS.slice(1)) delete process.env[k];
  ClaudeSession.sdk = {
    query: () => {
      let finish: (r: IteratorResult<unknown>) => void = () => {};
      const pending = new Promise<IteratorResult<unknown>>((r) => (finish = r));
      return {
        [Symbol.asyncIterator]: () => ({ next: () => pending }),
        close: () => finish({ value: undefined, done: true }),
        supportedCommands: () => Promise.resolve([]),
        stopTask: () => Promise.resolve(),
        getContextUsage: () => Promise.resolve(null),
        interrupt: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: (o: unknown) => o,
    tool: (name: string) => ({ name }),
  } as unknown as typeof ClaudeSession.sdk;
});

afterEach(async () => {
  ClaudeSession.sdk = null;
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const b of bases.splice(0)) {
    await fs.promises.rm(b, { recursive: true, force: true, maxRetries: 5 });
  }
});

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
};

function agent(id: string, cwd: string): AgentState {
  return {
    id,
    name: "A",
    model: "claude-opus-5-5[1m]",
    avatar: "A",
    color: "#fff",
    isDefault: true,
    session: {
      sessionId: null,
      config: { cwd, backend: "claude", model: "claude-opus-5-5[1m]" },
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        turns: 0,
        duration_ms: 0,
      },
    },
  };
}

// Recent, or the sweep at start archives them.
const T0 = Date.now() - 60_000;
const msg = (
  id: string,
  content: string,
  timestamp: number,
  over: Partial<Message> = {},
): Message => ({
  id,
  kind: "agent",
  agentId: "a-1",
  content,
  timestamp: T0 + timestamp,
  status: "done",
  ...over,
});

// Workspaces as the server saves them: <id>.json, and the history in
// history.db.
function seed(workspaces: Array<{ state: WorkspaceState; messages: Message[] }>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yoke-server-history-"));
  bases.push(base);
  const root = path.join(base, "repo");
  const web = path.join(base, "web");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(web, { recursive: true });
  fs.mkdirSync(path.join(base, "home"));
  fs.writeFileSync(path.join(web, "index.html"), "<html></html>");
  fs.writeFileSync(path.join(base, "config.toml"), "");
  process.env.HOME = path.join(base, "home");
  const dir = path.join(base, ".yoke", "cache", "workspaces");
  fs.mkdirSync(dir, { recursive: true });
  const db = new HistoryDb(historyFile(base));
  for (const { state: s, messages } of workspaces) {
    fs.writeFileSync(path.join(dir, `${s.id}.json`), JSON.stringify({ ...s, cwd: root }));
    db.save(s.id, messages, "all");
  }
  db.close();
  fs.writeFileSync(
    path.join(base, ".yoke", "cache", "index.json"),
    JSON.stringify({ workspaceIds: workspaces.map((w) => w.state.id) }),
  );
  return { base, web, dir };
}

const ws = (id: string, messages: Message[], archivedAt: number | null = null) => ({
  state: {
    id,
    name: id,
    project: "repo",
    hostId: "local",
    cwd: "",
    agents: [agent("a-1", "")],
    createdAt: T0,
    archivedAt,
  } as WorkspaceState,
  messages,
});

async function start(base: string, web: string) {
  const server = new Server(0, base, web);
  const port = await server.listening;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const frames: Array<Record<string, unknown>> = [];
  ws.on("message", (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as never));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  await until(() => frames.some((f) => f.type === "init"), "init");
  const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
  const nextFrame = (match: (frame: Record<string, unknown>) => boolean) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const receive = (raw: Buffer) => {
        const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (!match(frame)) return;
        ws.off("message", receive);
        ws.off("close", closed);
        resolve(frame);
      };
      const closed = () => {
        ws.off("message", receive);
        reject(Error("Socket closed before the requested frame"));
      };
      ws.on("message", receive);
      ws.once("close", closed);
    });
  const search = async (query: string) => {
    const seen = frames.length;
    send({ type: "search", query });
    await until(
      () => frames.slice(seen).some((f) => f.type === "search_results" && f.query === query),
      `search ${query}`,
    );
    const r = frames.slice(seen).find((f) => f.type === "search_results" && f.query === query)!;
    return (r.hits as Array<{ workspaceId: string; messageId: string }>).map(
      (h) => `${h.workspaceId}/${h.messageId}`,
    );
  };
  const live = (id: string) =>
    (server as unknown as { workspaces: Map<string, { messages: Message[] }> }).workspaces.get(id)!;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    ws.close();
    server.close();
  };
  return { server, frames, send, search, live, stop, nextFrame };
}

// history.db as it is on disk, through a connection of its own.
function rows(base: string, session: string): Array<Pick<Message, "id" | "status" | "content">> {
  const db = new DatabaseSync(historyFile(base), { readOnly: true });
  try {
    return (
      db.prepare("select body from messages where session = ? order by seq").all(session) as Array<{
        body: string;
      }>
    ).map((r) => {
      const m = JSON.parse(r.body) as Message;
      return { id: m.id, status: m.status, content: m.content };
    });
  } finally {
    db.close();
  }
}

describe("a real server saving histories", () => {
  it("calls a configured endpoint only for a manual check and aborts it on cancellation", async () => {
    const { base, web } = seed([ws("probe", [])]);
    let started!: (body: string) => void;
    let stopped!: () => void;
    const requestBody = new Promise<string>((resolve) => {
      started = resolve;
    });
    const requestClosed = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    let requests = 0;
    const endpoint = createServer((request, response) => {
      requests++;
      response.once("close", stopped);
      request.setEncoding("utf8");
      let payload = "";
      request.on("data", (chunk: string) => {
        payload += chunk;
      });
      request.once("end", () => started(payload));
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const address = endpoint.address();
    if (!address || typeof address === "string") throw Error("No test endpoint");
    fs.writeFileSync(
      path.join(base, "config.toml"),
      `[model_probes."claude-opus-5-5[1m]"]\nprotocol = "messages"\n` +
        `url = "http://127.0.0.1:${address.port}/v1/messages"\napi_model = "claude-opus-5-5"\n`,
    );
    const { send, nextFrame, stop } = await start(base, web);
    const target = { workspaceId: "probe", agentId: "a-1" };
    try {
      const lookupId = randomUUID();
      const snapshot = nextFrame((frame) => frame.requestId === lookupId);
      send({ type: "fingerprint_get", requestId: lookupId, ...target });
      expect(usageClientReply.parse(await snapshot)).toMatchObject({
        type: "fingerprint_snapshot",
        passive: null,
      });
      expect(requests).toBe(0);
      const requestId = randomUUID();
      const staleId = randomUUID();
      const stale = nextFrame((frame) => frame.requestId === staleId);
      send({
        type: "fingerprint_run",
        requestId: staleId,
        ...target,
        expectedModel: "older-model",
      });
      expect(usageClientReply.parse(await stale)).toMatchObject({
        outcome: { status: "model-changed" },
      });
      expect(requests).toBe(0);
      const result = nextFrame(
        (frame) => frame.type === "fingerprint_report" && frame.requestId === requestId,
      );
      const progress = nextFrame(
        (frame) => frame.type === "fingerprint_progress" && frame.requestId === requestId,
      );
      send({ type: "fingerprint_run", requestId, ...target, expectedModel: "claude-opus-5-5[1m]" });
      const payload = await Promise.race([
        requestBody,
        result.then((frame) => {
          throw Error("Probe ended early: " + JSON.stringify(frame));
        }),
      ]);
      expect(usageClientReply.parse(await progress)).toMatchObject({
        kind: "probe",
        phase: "running",
      });
      expect(JSON.parse(payload)).toMatchObject({
        model: "claude-opus-5-5",
        max_tokens: 64,
      });
      send({ type: "fingerprint_cancel", requestId });
      await requestClosed;
      expect(usageClientReply.parse(await result)).toMatchObject({
        type: "fingerprint_report",
        outcome: { status: "cancelled" },
      });
      expect(requests).toBe(1);
    } finally {
      stop();
      const closed = new Promise<void>((resolve) => endpoint.close(() => resolve()));
      endpoint.closeAllConnections();
      await closed;
    }
  }, 15_000);

  it("persists recorded per-model usage and serves the same totals over a fresh WebSocket", async () => {
    const initial = ws("priced", []);
    initial.state.agents[0].model = "claude-sonnet-5";
    initial.state.agents[0].session.config.model = "claude-sonnet-5";
    const { base, web } = seed([initial]);
    const sdk = ClaudeSession.sdk!;
    ClaudeSession.sdk = {
      ...sdk,
      query: (...args: Parameters<typeof sdk.query>) => ({
        ...sdk.query(...args),
        async *[Symbol.asyncIterator]() {
          const tape = await fs.promises.readFile(
            path.resolve(__dirname, "../../node/tests/snap/claude/two-turns.jsonl"),
            "utf8",
          );
          for (const line of tape.trim().split("\n")) {
            const { frame } = JSON.parse(line) as { frame?: SDKMessage };
            if (frame) yield frame;
            if (frame?.type === "result") return;
          }
        },
      }),
    };
    const first = await start(base, web);
    try {
      const passive = first.nextFrame((frame) => frame.type === "fingerprint_passive");
      first.send({ type: "send_message", workspaceId: "priced", content: "Offline replay" });
      expect(usageClientReply.parse(await passive)).toMatchObject({
        type: "fingerprint_passive",
        evidence: { status: "consistent" },
      });
    } finally {
      first.stop();
    }
    const second = await start(base, web);
    try {
      const requestId = randomUUID();
      const reply = second.nextFrame((frame) => frame.requestId === requestId);
      second.send({
        type: "usage_query",
        scope: { kind: "session", workspaceId: "priced" },
        window: "today",
        requestId,
      });
      const report = usageClientReply.parse(await reply);
      expect(report).toMatchObject({
        type: "usage_result",
        result: {
          turnCount: 1,
          totals: {
            modelRecords: 2,
            tokens: {
              inputTokens: { known: 901, reported: 2 },
              cacheReadTokens: { known: 23796, reported: 2 },
              cacheCreationTokens: { known: 3265, reported: 2 },
            },
          },
        },
      });
      if (report.type !== "usage_result" || typeof report.result === "string")
        throw Error("Usage query did not return model records");
      expect(
        report.result.models.map(({ model, attribution }) => ({ model, attribution })),
      ).toEqual([
        { model: "claude-haiku-4-5-20251001", attribution: "observed" },
        { model: "claude-sonnet-5", attribution: "observed" },
      ]);
    } finally {
      second.stop();
    }
  }, 15_000);

  it("retries a failed maintenance save before releasing history on a later sweep", async () => {
    const { base, web } = seed([ws("quiet", [msg("first", "old reply", 700)])]);
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const server = new Server(0, base, web);
    try {
      await server.listening;
      const w = server["workspaces"].get("quiet")!;
      w.messages[0].content = "updated";
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(HistoryDb.prototype, "save").mockImplementationOnce(() => {
        throw Error("Temporary write failure");
      });
      await vi.advanceTimersByTimeAsync(3600_000);
      expect(w.messagesLoaded).toBe(true);
      expect(rows(base, w.id)[0].content).toBe("old reply");
      await vi.advanceTimersByTimeAsync(5000);
      expect(w.messagesLoaded).toBe(true);
      expect(rows(base, w.id)[0].content).toBe("updated");
      await vi.advanceTimersByTimeAsync(3600_000 - 5000);
      expect(w.messagesLoaded).toBe(false);
      expect(w.isArchived).toBe(false);
    } finally {
      server.close();
      vi.useRealTimers();
    }
  });

  it("releases a reopened local transcript during maintenance without a restart", async () => {
    const old = Date.now() - 3600_000;
    const state = ws("quiet", [msg("first", "old reply", 0, { timestamp: old })]);
    state.state.createdAt = old;
    const { base, web } = seed([state]);
    const { server, send, stop } = await start(base, web);
    const workspace = server["workspaces"].get("quiet")!;
    try {
      expect(workspace.messagesLoaded).toBe(false);
      send({ type: "clear_context", workspaceId: workspace.id, agentId: "a-1" });
      await until(() => workspace.messages.length === 2, "reopen on a workspace action");
      server["persistWorkspaceNow"](workspace.id);
      vi.useFakeTimers({ toFake: ["Date"] });
      const now = Date.now();
      vi.setSystemTime(now + 29 * 60_000);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(true);
      vi.setSystemTime(now + 31 * 60_000);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(false);
      expect(workspace.isArchived).toBe(false);
      expect(rows(base, workspace.id).map((m) => m.content)).toEqual([
        "old reply",
        "A **A** context cleared",
      ]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("keeps a transcript during an asynchronous local command and releases it after completion", async () => {
    const { base, web } = seed([ws("quiet", [msg("first", "existing reply", 700)])]);
    const { server, send, stop } = await start(base, web);
    const workspace = server["workspaces"].get("quiet")!;
    const session = workspace.agents.get("a-1")!.session as ClaudeSession;
    let finish!: (value: null) => void;
    const usage = vi.spyOn(session, "getContextUsage").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    try {
      send({ type: "send_message", workspaceId: workspace.id, content: "/context" });
      await until(() => usage.mock.calls.length > 0, "start local command");
      server["archiveWorkspace"](workspace.id, false);
      expect(workspace.isArchived).toBe(false);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 3600_000);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(true);
      finish(null);
      await until(() => workspace.messages.some((m) => m.content === "/context"), "local command");
      server["persistWorkspaceNow"](workspace.id);
      vi.setSystemTime(Date.now() + 3600_000);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(false);
      const contents = rows(base, workspace.id).map((m) => m.content);
      expect(contents.slice(0, 2)).toEqual(["existing reply", "/context"]);
      expect(contents[2]).toContain("No active session");
    } finally {
      finish(null);
      stop();
      vi.useRealTimers();
    }
  });

  it("preserves history for a late backend event even without a running turn", async () => {
    const { base, web } = seed([
      ws("quiet", [
        msg("first", "previous reply", 700, {
          events: [{ kind: "tool_use", content: "started", toolUseId: "late" }],
        }),
      ]),
    ]);
    const { server, stop } = await start(base, web);
    const workspace = server["workspaces"].get("quiet")!;
    const session = workspace.agents.get("a-1")!.session as ClaudeSession;
    const transport = vi.spyOn(session, "canReleaseHistory", "get").mockReturnValue(false);
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 3600_000);
      expect(workspace.isQuiet).toBe(true);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(true);
      session.emit("event", { kind: "tool_result", toolUseId: "late", content: "finished later" });
      server["persistWorkspaceNow"](workspace.id);
      expect(workspace.messages[0].events?.[0].toolResult).toBe("finished later");
      transport.mockRestore();
      vi.setSystemTime(Date.now() + 3600_000);
      const wake = vi.spyOn(session, "wake", "get").mockReturnValue({
        at: Date.now() + 2000,
        reason: "scheduled",
      });
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(true);
      wake.mockRestore();

      const link = workspace.projectLink!;
      workspace.projectLink = { ...link, unreported: false };
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(true);
      workspace.projectLink = link;
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(false);
      session.emit("event", {
        kind: "tool_result",
        toolUseId: "late",
        content: "changed after release",
      });
      expect(workspace.messagesLoaded).toBe(true);
      expect(workspace.messages[0].events?.[0].toolResult).toBe("changed after release");
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("persists transcript changes after browsing an archive", async () => {
    const { base, web } = seed([ws("ws-a", [msg("first", "old reply", 700)], 5)]);
    const { frames, send, stop } = await start(base, web);
    try {
      send({ type: "load_messages", workspaceId: "ws-a", includeAgents: true });
      await until(
        () => frames.some((frame) => frame.type === "workspace_messages"),
        "archive page",
      );
      expect(frames.find((f) => f.type === "workspace_messages")).toMatchObject({
        agents: [{ id: "a-1" }],
      });
      send({ type: "clear_context", workspaceId: "ws-a", agentId: "a-1" });
      await until(() => frames.some((frame) => frame.type === "new_message"), "context clear");
    } finally {
      stop();
    }
    expect(rows(base, "ws-a").map((m) => m.content)).toEqual([
      "old reply",
      "A **A** context cleared",
    ]);
  });

  it("keeps an old quiet transcript on disk until an agent action needs it", async () => {
    vi.spyOn(git, "repositoryRoot").mockImplementation((cwd) => cwd);
    vi.spyOn(git, "gitWorktrees").mockResolvedValue([]);
    vi.spyOn(GitScanner.prototype, "scan").mockResolvedValue();
    const timestamp = Date.now() - 3600_000;
    const context = { tokens: 123, window: 100_000 };
    const old = ws("quiet", [msg("first", "old reply", 0, { timestamp, context })]);
    old.state.createdAt = timestamp;
    const { base, web } = seed([old]);
    const { server, frames, send, stop } = await start(base, web);
    const w = server["workspaces"].get("quiet")!;
    try {
      expect(w.isArchived).toBe(false);
      expect(w.messagesLoaded).toBe(false);
      expect(w.getInfo(false).agents[0].context).toEqual(context);
      expect(await server["projects"]["status"](w.projectLink!.projectId)).toContain(
        "last reply: old reply",
      );
      expect(w.messagesLoaded).toBe(false);
      send({ type: "load_messages", workspaceId: "quiet" });
      await until(() => frames.some((f) => f.type === "workspace_messages"), "old page");
      const page = frames.find((f) => f.type === "workspace_messages");
      expect(page?.messages).toMatchObject([{ id: "first", content: "old reply" }]);
      expect(w.messagesLoaded).toBe(false);

      send({ type: "clear_context", workspaceId: "quiet", agentId: "a-1" });
      await until(() => w.messages.length === 2, "context clear after loading the transcript");
      expect(w.messages.map((m) => m.content)).toEqual(["old reply", "A **A** context cleared"]);
    } finally {
      stop();
    }
    expect(rows(base, "quiet").map((m) => m.id)).toContain("first");
  });

  it("hydrates reporting and scheduled wakes across the daily maintenance boundary", async () => {
    const timestamp = Date.now() - 3600_000;
    const old = ws("quiet", [msg("first", "old reply", 0, { timestamp })]);
    old.state.createdAt = timestamp;
    const { base, web } = seed([old]);
    const { server, send, stop } = await start(base, web);
    const workspace = server["workspaces"].get("quiet")!;
    const session = workspace.agents.get("a-1")!.session as ClaudeSession;
    try {
      expect(workspace.messagesLoaded).toBe(false);
      send({ type: "set_reporting", workspaceId: workspace.id, reports: true });
      await until(() => workspace.projectLink?.unreported !== true, "enable reporting");
      expect(workspace.messagesLoaded).toBe(true);

      send({ type: "set_reporting", workspaceId: workspace.id, reports: false });
      await until(() => workspace.projectLink?.unreported === true, "disable reporting");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 25 * 3600_000);
      await server["releaseIdleHistories"]();
      expect(workspace.messagesLoaded).toBe(false);

      vi.spyOn(session, "wakeDue", "get").mockReturnValueOnce(true);
      vi.spyOn(session, "takeWake").mockReturnValueOnce({
        prompt: "continue",
        reason: "scheduled",
      });
      const dispatch = vi.spyOn(session, "send").mockResolvedValue();
      session.emit("wakeDue");
      await until(() => dispatch.mock.calls.length > 0, "scheduled prompt");
      expect(dispatch).toHaveBeenCalledWith("continue", []);
      expect(workspace.messages[0]).toMatchObject({ id: "first", content: "old reply" });
      expect(workspace.messagesLoaded).toBe(true);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("keeps old queued and rate-limited sessions ready for restart recovery", async () => {
    const timestamp = Date.now() - 3600_000;
    const queued = ws("queued", [
      msg("m-queued", "waiting", 0, {
        timestamp,
        kind: "user",
        agentId: null,
        status: "queued",
        queuedFor: "a-1",
      }),
    ]);
    const retry = ws("retry", [msg("m-retry", "try again", 0, { timestamp })]);
    const due = Date.now() + 60_000;
    retry.state.agents[0].pausedUntil = due;
    retry.state.agents[0].lastPrompt = "try again";
    queued.state.createdAt = retry.state.createdAt = timestamp;
    const { base, web } = seed([queued, retry]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = new Server(0, base, web);
    try {
      await server.listening;
      const queuedWorkspace = server["workspaces"].get("queued")!;
      expect(queuedWorkspace.messagesLoaded).toBe(true);
      expect(queuedWorkspace.messages[0]).toMatchObject({ status: "queued", queuedFor: "a-1" });
      const retryWorkspace = server["workspaces"].get("retry")!;
      expect(retryWorkspace.messagesLoaded).toBe(true);
      expect(retryWorkspace.agents.get("a-1")).toMatchObject({
        pausedUntil: due,
        retryPending: true,
      });
    } finally {
      server.close();
      vi.useRealTimers();
    }
  });

  it("can archive and restore an old unloaded transcript", async () => {
    const timestamp = Date.now() - 3600_000;
    const old = ws("quiet", [msg("first", "old reply", 0, { timestamp })]);
    old.state.createdAt = timestamp;
    const { base, web } = seed([old]);
    const { server, send, stop } = await start(base, web);
    const w = server["workspaces"].get("quiet")!;
    try {
      expect(w.messagesLoaded).toBe(false);
      send({ type: "archive_workspace", workspaceId: w.id });
      await until(() => w.isArchived, "archive cold workspace");
      expect(w.messagesLoaded).toBe(false);
      expect(rows(base, w.id).map((m) => m.id)).toEqual(["first"]);

      send({ type: "unarchive_workspace", workspaceId: w.id });
      await until(() => !w.isArchived, "restore cold workspace");
      expect(w.messages.map((m) => m.id)).toEqual(["first"]);
    } finally {
      stop();
    }
  });

  it.each(["mark_seen", "archive"])(
    "flushes a cold workspace's %s change at shutdown after a failed save",
    async (action) => {
      const timestamp = Date.now() - 3600_000;
      const old = ws("quiet", [msg("first", "old reply", 0, { timestamp })]);
      old.state.createdAt = timestamp;
      old.state.unread = 1;
      const { base, web, dir } = seed([old]);
      const { server, stop } = await start(base, web);
      const w = server["workspaces"].get("quiet")!;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const saver = server as unknown as { save: (workspace: typeof w, all?: boolean) => void };
      const save = vi.spyOn(saver, "save").mockImplementationOnce(() => {
        throw Error("Temporary write failure");
      });
      try {
        expect(w.messagesLoaded).toBe(false);
        if (action === "archive") {
          expect(() => server["archiveWorkspace"](w.id, false)).toThrow("Temporary write failure");
        } else {
          w.unseen = 0;
          server["persistWorkspace"](w.id);
          await vi.advanceTimersByTimeAsync(500);
        }
        expect(save).toHaveBeenCalledTimes(1);
      } finally {
        stop();
        vi.useRealTimers();
      }
      expect(save.mock.calls.filter(([workspace]) => workspace === w)).toHaveLength(2);
      const stored = JSON.parse(
        fs.readFileSync(path.join(dir, "quiet.json"), "utf8"),
      ) as WorkspaceState;
      if (action === "archive") expect(stored.archivedAt).toBe(w.archivedAt);
      else expect(stored.unread).toBeUndefined();
      expect(rows(base, w.id).map((m) => m.id)).toEqual(["first"]);
    },
  );

  it.each([true, false])("completes archive after a failed write (cold: %s)", async (cold) => {
    const timestamp = Date.now() - (cold ? 3600_000 : 1000);
    const item = ws("retry", [msg("first", "old", 0, { timestamp })]);
    item.state.createdAt = timestamp;
    const { base, web } = seed([item]);
    const { server, stop, frames } = await start(base, web);
    const w = server["workspaces"].get("retry")!;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const saver = server as unknown as { save: (workspace: typeof w, all?: boolean) => void };
    const save = vi.spyOn(saver, "save").mockImplementationOnce(() => {
      throw Error("Temporary write failure");
    });
    try {
      expect(w.messagesLoaded).toBe(!cold);
      if (!cold) w.messages[0].content = "edited";
      expect(() => server["archiveWorkspace"](w.id, false)).toThrow("Temporary write failure");
      expect(frames.some((f) => f.type === "workspace_archived")).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(save).toHaveBeenLastCalledWith(w, true);
      expect(w.messagesLoaded).toBe(false);
      expect(server["dormantHistories"].has(w.id)).toBe(false);
      expect(rows(base, w.id)[0].content).toBe(cold ? "old" : "edited");
      vi.useRealTimers();
      await until(() => frames.some((f) => f.type === "workspace_archived"), "archive retry");
      expect(frames.filter((f) => f.type === "workspace_archived")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      stop();
    }
  });

  it("does not delay a newer save behind an earlier retry", async () => {
    const { base, web } = seed([ws("retry", [msg("first", "old", 0)])]);
    const { server, stop } = await start(base, web);
    const w = server["workspaces"].get("retry")!;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(HistoryDb.prototype, "save").mockImplementationOnce(() => {
      throw Error("Temporary write failure");
    });
    try {
      w.messages[0].content = "edited";
      w.touch(["first"]);
      server["persistWorkspace"](w.id);
      await vi.advanceTimersByTimeAsync(500);
      expect(rows(base, w.id)[0].content).toBe("old");
      w.messages[0].content = "latest";
      w.touch(["first"]);
      server["persistWorkspace"](w.id);
      await vi.advanceTimersByTimeAsync(500);
      expect(rows(base, w.id)[0].content).toBe("latest");
    } finally {
      vi.useRealTimers();
      stop();
    }
  });

  it("keeps legacy tool calls searchable after releasing an old history", async () => {
    const timestamp = Date.now() - 3600_000;
    const item = ws("legacy", [
      msg("first", "narwhal", 0, {
        timestamp,
        events: [{ kind: "tool_use", toolName: "Read" }] as Message["events"],
      }),
    ]);
    item.state.createdAt = timestamp;
    const { base, web } = seed([item]);
    const load = vi.spyOn(HistoryDb.prototype, "load");
    const first = await start(base, web);
    const db = new HistoryDb(historyFile(base));
    try {
      expect(first.server["workspaces"].get("legacy")!.messagesLoaded).toBe(false);
      expect(load).not.toHaveBeenCalledWith("legacy");
      expect(db.load("legacy")[0].events?.[0].content).toBeUndefined();
      expect(await first.search("narwhal")).toEqual(["legacy/first"]);
      first.send({ type: "load_messages", workspaceId: "legacy" });
      await until(() => first.frames.some((f) => f.type === "workspace_messages"), "legacy page");
      expect(first.frames.find((f) => f.type === "workspace_messages")?.messages).toMatchObject([
        { events: [{ kind: "tool_use", content: "" }] },
      ]);
      expect(first.server["workspaces"].get("legacy")!.messagesLoaded).toBe(false);
    } finally {
      db.close();
      first.stop();
    }
    const second = await start(base, web);
    try {
      expect(await second.search("narwhal")).toEqual(["legacy/first"]);
    } finally {
      second.stop();
    }
  });

  it("never reattaches a worker on a later save after a failed restore", async () => {
    const { base, web, dir } = seed([ws("shelved", [msg("first", "old", 0)], 123)]);
    const { server, stop } = await start(base, web);
    const w = server["workspaces"].get("shelved")!;
    const saver = server as unknown as { save: (workspace: typeof w, all?: boolean) => void };
    vi.spyOn(saver, "save").mockImplementationOnce(() => {
      throw Error("Temporary write failure");
    });
    try {
      expect(() => server["unarchiveWorkspace"](w)).toThrow("Temporary write failure");
      w.projectLink = undefined;
      server["persistWorkspaceNow"](w.id);
      expect(w.projectLink).toBeUndefined();
      expect(w.archivedAt).toBe(123);
    } finally {
      stop();
    }
    const stored = JSON.parse(
      fs.readFileSync(path.join(dir, "shelved.json"), "utf8"),
    ) as WorkspaceState;
    expect(stored.archivedAt).toBe(123);
    expect(stored.projectLink).toBeUndefined();
  });

  it("uses the known diff base while Git status is being refreshed", async () => {
    const { base, web } = seed([ws("ws-a", [])]);
    const server = new Server(0, base, web);
    try {
      await server.listening;
      const w = server["workspaces"].get("ws-a")!;
      w.git = { branch: "feature", dirty: 0, ahead: 1, behind: 0 };
      w.pr = {
        number: 1,
        url: "https://example.invalid/pr/1",
        title: "PR",
        state: "open",
        draft: false,
        checks: null,
        base: "release",
      };
      const refresh = vi
        .spyOn(server["git"], "refresh")
        .mockResolvedValue({ git: w.git, pr: null });
      expect(await server["diffBase"](w.id)).toBe("release");
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rechecks the diff base after the last browser went away", async () => {
    const { base, web } = seed([ws("ws-a", [])]);
    const { server, stop } = await start(base, web);
    try {
      const w = server["workspaces"].get("ws-a")!;
      w.git = { branch: "feature", dirty: 0, ahead: 1, behind: 0 };
      w.pr = {
        number: 1,
        url: "https://example.invalid/pr/1",
        title: "PR",
        state: "open",
        draft: false,
        checks: null,
        base: "release",
      };
      const nextGit = { ...w.git, branch: "other" };
      const nextPr = { ...w.pr, base: "main" };
      server["stopClientPolling"]();
      vi.spyOn(server["git"], "refresh").mockResolvedValue({
        git: nextGit,
        pr: nextPr,
      });
      expect(await server["diffBase"](w.id)).toBe("main");
    } finally {
      stop();
    }
  });

  it.each(["load_messages", "load_message_details", "load_subagent_events"])(
    "reports an unreadable archived transcript for %s",
    async (type) => {
      const { base, web } = seed([ws("ws-a", [msg("a0", "archived", 700)], 5)]);
      const db = new DatabaseSync(historyFile(base));
      db.prepare("update messages set body = ? where session = ? and id = ?").run(
        "{",
        "ws-a",
        "a0",
      );
      db.close();
      const { frames, send, stop } = await start(base, web);
      vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        send({ type, workspaceId: "ws-a", messageId: "a0", taskId: "task" });
        await vi.waitFor(
          () =>
            expect(frames.find((frame) => frame.type === "error")?.message).toContain(
              'History of "ws-a" could not be read',
            ),
          { timeout: 500 },
        );
      } finally {
        stop();
      }
    },
  );

  it("pages and expands an archive without loading the whole transcript", async () => {
    const { base, web } = seed([
      ws(
        "ws-a",
        [
          msg("a0", "earliest", 700),
          msg("a1", "older", 800),
          msg("a2", "tied before the page", 900),
          msg("a3", "tied on the page", 900, {
            events: [
              {
                kind: "subagent_start",
                content: "",
                subagent: {
                  taskId: "task",
                  description: "Read the file",
                  status: "running",
                  events: [{ kind: "text", content: "File was read." }],
                },
              },
            ],
          }),
          msg("a4", "newest", 1000),
        ],
        5,
      ),
    ]);
    const { frames, send, live, stop } = await start(base, web);
    const request = async (type: string, reply: string, fields: Record<string, unknown>) => {
      const start = frames.length;
      send({ type, workspaceId: "ws-a", ...fields });
      await until(() => frames.slice(start).some((f) => f.type === reply), reply);
      return frames.slice(start).find((f) => f.type === reply);
    };
    try {
      const latest = await request("load_messages", "workspace_messages", { limit: 2 });
      expect((latest?.messages as Message[]).map((m) => m.id)).toEqual(["a3", "a4"]);
      const older = await request("load_messages", "workspace_messages", {
        before: T0 + 900,
        limit: 1,
      });
      expect((older?.messages as Message[]).map((m) => m.id)).toEqual(["a1", "a2", "a3"]);
      expect(older?.hasMore).toBe(true);
      const details = await request("load_message_details", "message_details", { messageId: "a3" });
      expect(details?.events).toMatchObject([{ subagent: { status: "stopped", eventCount: 1 } }]);
      const task = await request("load_subagent_events", "subagent_events", {
        messageId: "a3",
        taskId: "task",
      });
      expect(task?.events).toEqual([{ kind: "text", content: "File was read." }]);
      expect(live("ws-a").messages).toHaveLength(0);
      expect(rows(base, "ws-a")).toHaveLength(5);
    } finally {
      stop();
    }
  });

  it("polls Git while a browser is connected and refreshes immediately on reconnect", async () => {
    const { base, web } = seed([]);
    const scan = vi.spyOn(GitScanner.prototype, "scan").mockResolvedValue();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = new Server(0, base, web);
    let socket: WebSocket | undefined;
    try {
      const port = await server.listening;
      const connect = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
        socket = ws;
        await new Promise<void>((resolve, reject) => {
          ws.once("open", resolve);
          ws.once("error", reject);
        });
        return ws;
      };
      vi.advanceTimersByTime(3000);
      expect(scan).not.toHaveBeenCalled();
      const first = await connect();
      expect(scan).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3000);
      expect(scan).toHaveBeenCalledTimes(2);
      await new Promise<void>((resolve) => {
        first.once("close", () => resolve());
        first.close();
      });
      vi.advanceTimersByTime(3000);
      expect(scan).toHaveBeenCalledTimes(2);
      await connect();
      expect(scan).toHaveBeenCalledTimes(3);
    } finally {
      socket?.terminate();
      server.close();
      vi.useRealTimers();
    }
  });

  it("saves a finished message an event changes later (a background task's end)", async () => {
    const { base, web } = seed([ws("ws-a", [msg("a1", "started a task", 1000)])]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { live, stop } = await start(base, web);
    try {
      const w = live("ws-a") as unknown as {
        messages: Message[];
        streamed: (m: Message, e: { kind: string; content: string }) => void;
      };
      const done = w.messages[0];
      done.content = "started a task; it finished";
      w.streamed(done, { kind: "notice", content: "task done" });
      await until(
        () => rows(base, "ws-a")[0].content === "started a task; it finished",
        "the late change saved",
      );
    } finally {
      stop();
    }
  });

  it("the sidebar finds what was said in live and archived histories", async () => {
    const { base, web } = seed([
      ws("ws-a", [msg("u1", "the zeppelin bug again", 1000, { kind: "user", agentId: null })]),
      ws("ws-b", [msg("b1", "a narwhal in the archive", 900)], 5),
    ]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { search, stop } = await start(base, web);
    try {
      expect(await search("NARWHAL")).toEqual(["ws-b/b1"]);
      expect(await search("zeppelin")).toEqual(["ws-a/u1"]);
    } finally {
      stop();
    }
  });

  // What history.db holds when the server died mid-turn: the turn as last
  // saved, still streaming.
  function crashMidTurn(base: string, session: string, m: Message): void {
    const db = new DatabaseSync(historyFile(base));
    const body = JSON.stringify(m);
    const hash = createHash("sha1").update(body).digest("base64");
    const { seq } = db
      .prepare("select max(seq) + 1 as seq from messages where session = ?")
      .get(session) as { seq: number };
    db.prepare("insert into messages values (?, ?, ?, ?, ?, ?, ?, ?)").run(
      session,
      m.id,
      seq,
      m.timestamp,
      m.kind,
      m.status,
      hash,
      body,
    );
    db.close();
  }

  async function restartedMidTurn() {
    const { base, web } = seed([
      ws("ws-a", [msg("u1", "hello", 1000, { kind: "user", agentId: null })]),
    ]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    (await start(base, web)).stop();
    crashMidTurn(
      base,
      "ws-a",
      msg("a1", "half an answer about quokkas", 1001, { status: "streaming" }),
    );
    return { base, web };
  }

  it("writes a turn a restart cut short at once, naming only it", async () => {
    const { base, web } = await restartedMidTurn();
    const save = vi.spyOn(HistoryDb.prototype, "save");
    const { stop } = await start(base, web);
    try {
      expect(rows(base, "ws-a").find((m) => m.id === "a1")!.content).toBe(
        "half an answer about quokkas\n\n*\\[interrupted\\]*",
      );
      const calls = save.mock.calls.filter(([s]) => s === "ws-a");
      expect(calls).toHaveLength(1);
      expect(calls[0][2]).toBeInstanceOf(Set);
      expect([...(calls[0][2] as Set<string>)]).toEqual(["a1"]);
    } finally {
      stop();
    }
  });

  it("finds a turn a restart cut short without waiting for another save", async () => {
    const { base, web } = await restartedMidTurn();
    const { search, stop } = await start(base, web);
    try {
      expect(rows(base, "ws-a").find((m) => m.id === "a1")!.status).toBe("done");
      expect(await search("quokkas")).toEqual(["ws-a/a1"]);
    } finally {
      stop();
    }
  });

  it("writes only what was marked as it goes, and compares every message before archiving and on shutdown", async () => {
    const { base, web } = seed([
      ws("ws-a", [
        msg("u1", "first", 1000, { kind: "user", agentId: null }),
        msg("a1", "reply", 1001),
      ]),
      ws("ws-c", [msg("c1", "other", 1000)]),
    ]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const save = vi.spyOn(HistoryDb.prototype, "save");
    const { send, frames, live, stop } = await start(base, web);
    try {
      // Changed in memory by a path that did not mark it.
      live("ws-a").messages[0].content = "first, edited";
      live("ws-c").messages[0].content = "other, edited";
      send({ type: "clear_context", workspaceId: "ws-a", agentId: "a-1" });
      await until(
        () => rows(base, "ws-a").some((m) => m.content.includes("context cleared")),
        "the system message saved",
      );
      expect(rows(base, "ws-a")[0].content).toBe("first");

      save.mockClear();
      send({ type: "archive_workspace", workspaceId: "ws-a" });
      await until(
        () => frames.some((f) => f.type === "workspace_archived" && f.workspaceId === "ws-a"),
        "archived",
      );
      expect(save.mock.calls.filter(([s]) => s === "ws-a").map((c) => c[2])).toEqual(["all"]);
      expect(rows(base, "ws-a")[0].content).toBe("first, edited");
      expect(rows(base, "ws-c")[0].content).toBe("other");
    } finally {
      stop();
    }
    expect(rows(base, "ws-c")[0].content).toBe("other, edited");
  });

  it("an interrupted turn at shutdown is saved as such", async () => {
    const { base, web } = seed([ws("ws-a", [])]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { send, frames, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-a", content: "tell me about axolotls" });
      await until(
        () =>
          frames.some(
            (f) =>
              f.type === "new_message" &&
              (f.message as Message).kind === "agent" &&
              (f.message as Message).status === "streaming",
          ),
        "the turn started",
      );
    } finally {
      stop();
    }
    const saved = rows(base, "ws-a").filter((m) => m.content !== "tell me about axolotls");
    expect(saved.map((m) => m.status)).toEqual(["done"]);
    expect(saved[0].content).toContain("interrupted");
  });

  it("never saves an empty history over one it could not read", async () => {
    const { base, web } = seed([ws("ws-a", [msg("a1", "kept", 1000)])]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new DatabaseSync(historyFile(base));
    db.prepare("insert into messages values (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "ws-a",
      "a2",
      99,
      2000,
      "agent",
      "done",
      "x",
      '{"id":"a2","cont',
    );
    db.close();
    const { stop } = await start(base, web);
    stop();
    const saved = new DatabaseSync(historyFile(base), { readOnly: true });
    try {
      expect(
        saved.prepare("select id from messages where session = 'ws-a' order by seq").all(),
      ).toEqual([{ id: "a1" }, { id: "a2" }]);
    } finally {
      saved.close();
    }
  });
});
