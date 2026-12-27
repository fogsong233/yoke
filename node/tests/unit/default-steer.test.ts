import { describe, it, expect, vi, onTestFinished } from "vitest";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  Workspace,
  type Message,
  type WorkspaceCallbacks,
} from "../../../server/core/workspace/workspace";
import {
  HostRegistry,
  type Host,
  type HostInfo,
  type HostSessionHandle,
} from "agent-team-wire/protocol/host";
import type { SessionConfig, SessionState, UsageStats } from "agent-team-wire/protocol/session";
import { RemoteHost } from "../../../server/core/remote";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { LocalWorkspaces } from "../../../server/local/workspace/local";
import { closeHistory } from "../../../server/local/workspace/state";
import { leadToolset, type PanelApi } from "../../../server/core/project/tools";

const emptyUsage: UsageStats = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
  turns: 0,
  duration_ms: 0,
};

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

class InterruptibleSession extends EventEmitter implements HostSessionHandle {
  sessionId: string | null = "sess-preserved";
  usage: UsageStats = { ...emptyUsage };
  isRunning = false;
  interruptPending = false;
  sent: string[] = [];
  interrupts = 0;
  aborts = 0;
  concurrentSends = 0;
  autoSettleInterrupt = true;

  constructor(private config: SessionConfig) {
    super();
  }

  send(prompt: string): Promise<void> {
    if (this.isRunning) this.concurrentSends++;
    this.sent.push(prompt);
    this.isRunning = true;
    this.emit("runState", "working");
    return Promise.resolve();
  }

  interrupt(): Promise<boolean> {
    if (!this.isRunning) return Promise.resolve(false);
    this.interrupts++;
    this.interruptPending = true;
    if (this.autoSettleInterrupt) {
      setTimeout(() => this.finishInterrupt(), 0);
    }
    return Promise.resolve(true);
  }

  finishInterrupt(nextState: "idle" | "waiting" = "idle"): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.interruptPending = false;
    this.emit("event", { kind: "result", content: "", interrupted: true });
    this.emit("runState", nextState);
  }

  finishNormal(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.interruptPending = false;
    this.emit("event", { kind: "result", content: "" });
    this.emit("runState", "idle");
  }

  abort(): void {
    this.aborts++;
    this.isRunning = false;
    this.interruptPending = false;
    this.emit("runState", "idle");
  }

  getState(): SessionState {
    return { sessionId: this.sessionId, config: this.config, usage: this.usage };
  }
}

class NativeSteerSession extends InterruptibleSession {
  steeredCalls: Array<{ message: string; inputId: string }> = [];
  acceptSteer = true;
  canSteer = true;

  steer(message: string, inputId: string): Promise<boolean> {
    this.steeredCalls.push({ message, inputId });
    return Promise.resolve(this.acceptSteer);
  }
}

class TestHost implements Host {
  readonly id = "local";
  readonly label = "Local";
  readonly type = "local" as const;
  readonly connected = true;
  sessions = new Map<string, InterruptibleSession>();

  getInfo(): HostInfo {
    return { id: this.id, label: this.label, type: this.type, connected: this.connected };
  }

  createSession(agentId: string, config: SessionConfig): HostSessionHandle {
    const s =
      config.backend === "codex"
        ? new NativeSteerSession(config)
        : new InterruptibleSession(config);
    this.sessions.set(agentId, s);
    return s;
  }

  destroySession(agentId: string): void {
    this.sessions.get(agentId)?.abort();
    this.sessions.delete(agentId);
  }

  restoreSession(agentId: string, state: SessionState): HostSessionHandle {
    return this.createSession(agentId, state.config);
  }
}

function makeWorkspace(
  backend: "claude" | "agy" | "cursor" | "qoder" | "codex",
  cb: Partial<WorkspaceCallbacks> = {},
) {
  const host = new TestHost();
  const registry = new HostRegistry();
  registry.register(host);
  const ws = new Workspace("ws-1", "demo", "demo", "local", "/tmp", registry, {
    onNewMessage: () => {},
    onStreamEvent: () => {},
    onMessageDone: () => {},
    ...cb,
  });
  const model =
    backend === "codex"
      ? "gpt-6-astra"
      : backend === "agy"
        ? "agy/gemini-4-carbon"
        : backend === "cursor"
          ? "cursor/auto"
          : backend === "qoder"
            ? "qoder/auto"
            : "claude-fable-5";
  const agent = ws.addAgent("Alpha", model, "a", "#888", { backend });
  const session = host.sessions.get(agent.id)!;
  return { ws, host, agent, session };
}

describe("default busy-time steer", () => {
  it.each(["claude", "agy", "cursor", "qoder"] as const)(
    "interrupts a busy %s turn cleanly, preserves history and context, and sends the new message immediately",
    async (backend) => {
      const { ws, session } = makeWorkspace(backend);
      await ws.sendMessage("first task");
      session.emit("event", { kind: "text_delta", content: "partial answer" });
      session.emit("event", {
        kind: "tool_use",
        toolUseId: "t1",
        toolName: "Read",
        content: "Read a.ts",
      });
      session.emit("event", {
        kind: "tool_result",
        toolUseId: "t1",
        content: "ok",
      });

      await ws.sendMessage("change direction now");
      await vi.waitFor(() => expect(session.sent).toEqual(["first task", "change direction now"]));

      expect(session.interrupts).toBe(1);
      expect(session.aborts).toBe(0);
      expect(session.concurrentSends).toBe(0);
      expect(session.sessionId).toBe("sess-preserved");

      const replies = ws.messages.filter((m) => m.kind === "agent");
      expect(replies).toHaveLength(2);
      expect(replies[0].status).toBe("done");
      expect(replies[0].content).toContain("partial answer");
      expect(replies[0].content).toContain("interrupted");
      expect(replies[0].events?.some((e) => e.toolUseId === "t1" && e.toolResult === "ok")).toBe(
        true,
      );
      expect(replies[1].status).toBe("streaming");

      const secondUser = ws.messages.find((m) => m.content === "change direction now")!;
      expect(secondUser.status).toBe("done");
      expect(secondUser.queuedFor).toBeUndefined();
    },
  );

  it("uses native steer on Codex by default and falls back to immediate send when the turn just ended", async () => {
    const { ws, session } = makeWorkspace("codex");
    const codex = session as NativeSteerSession;

    await ws.sendMessage("first");
    await ws.sendMessage("steer this");
    expect(codex.steeredCalls).toHaveLength(1);
    expect(codex.interrupts).toBe(0);
    expect(codex.aborts).toBe(0);

    const steeredMsg = ws.messages.find((m) => m.content === "steer this")!;
    expect(steeredMsg.steering).toBe(true);
    codex.emit("steered", steeredMsg.id);
    expect(steeredMsg.status).toBe("done");
    expect(steeredMsg.steering).toBeUndefined();

    // If native steer returns false right as the turn finishes, it dispatches immediately.
    codex.acceptSteer = false;
    const origSteer = codex.steer.bind(codex);
    codex.steer = async (message, inputId) => {
      const taken = await origSteer(message, inputId);
      codex.finishNormal();
      return taken;
    };
    await ws.sendMessage("right after end");
    await tick(20);
    expect(codex.sent).toEqual(["first", "right after end"]);
    expect(codex.interrupts).toBe(0);
  });

  it("keeps explicit delivery='queue' queued and cancellable on both Codex and non-native backends", async () => {
    for (const backend of ["codex", "claude"] as const) {
      const { ws, session } = makeWorkspace(backend);
      await ws.sendMessage("first");
      await ws.sendMessage("wait for turn", undefined, undefined, undefined, undefined, "queue");
      await tick(20);

      expect(session.interrupts).toBe(0);
      expect(session.aborts).toBe(0);
      expect(session.sent).toEqual(["first"]);
      if (session instanceof NativeSteerSession) expect(session.steeredCalls).toEqual([]);

      const queued = ws.messages.find((m) => m.content === "wait for turn")!;
      expect(queued.status).toBe("queued");
      expect(queued.steering).toBeUndefined();
      expect(ws.cancelQueued(queued.id)).toBe(true);
      expect(ws.messages.some((m) => m.id === queued.id)).toBe(false);

      await ws.sendMessage("still queued", undefined, undefined, undefined, undefined, "queue");
      session.finishNormal();
      await tick(20);
      expect(session.sent).toEqual(["first", "still queued"]);
    }
  });

  it("does not escalate rapid back-to-back steers into hard abort and preempts queued messages", async () => {
    const { ws, session } = makeWorkspace("claude");
    session.autoSettleInterrupt = false;

    await ws.sendMessage("first");
    await ws.sendMessage("queued-earlier", undefined, undefined, undefined, undefined, "queue");
    await ws.sendMessage("urgent-1");
    await ws.sendMessage("urgent-2");

    expect(session.interrupts).toBe(1);
    expect(session.aborts).toBe(0);
    expect(session.sent).toEqual(["first"]);

    session.finishInterrupt("waiting");
    await tick(20);
    expect(session.sent).toEqual(["first", "urgent-1"]);

    session.finishNormal();
    await tick(20);
    expect(session.sent).toEqual(["first", "urgent-1", "urgent-2"]);

    session.finishNormal();
    await tick(20);
    expect(session.sent).toEqual(["first", "urgent-1", "urgent-2", "queued-earlier"]);
    expect(session.concurrentSends).toBe(0);
  });

  it("never interrupts a busy worker on Lead or panel background deliver()", async () => {
    const { ws, session } = makeWorkspace("claude");
    await ws.sendMessage("worker task");
    const outcome = ws.deliver(
      "check this later",
      { workspaceId: "lead-1", name: "lead", role: "lead" },
      "[From the project lead]\n\ncheck this later",
    );
    await tick(20);

    expect(outcome).toBe("queued");
    expect(session.interrupts).toBe(0);
    expect(session.aborts).toBe(0);
    expect(session.sent).toEqual(["worker task"]);

    session.finishNormal();
    await tick(20);
    expect(session.sent).toEqual(["worker task", "[From the project lead]\n\ncheck this later"]);
  });

  it("allows Lead deliver(..., 'steer') to interrupt a busy non-native worker and preempt queued lead messages", async () => {
    const { ws, session } = makeWorkspace("claude");
    session.autoSettleInterrupt = false;
    const lead = { workspaceId: "lead-1", name: "lead", role: "lead" as const };
    await ws.sendMessage("worker task");

    const queued = ws.deliver(
      "later follow-up",
      lead,
      "[From the project lead]\n\nlater follow-up",
    );
    expect(queued).toBe("queued");
    expect(session.interrupts).toBe(0);

    const urgent = ws.deliver("pivot now", lead, "[From the project lead]\n\npivot now", "steer");
    await tick(20);
    expect(urgent).toBe("interrupted");
    expect(session.interrupts).toBe(1);
    expect(session.aborts).toBe(0);

    session.finishInterrupt("waiting");
    await tick(20);
    expect(session.sent).toEqual(["worker task", "[From the project lead]\n\npivot now"]);

    session.finishNormal();
    await tick(20);
    expect(session.sent).toEqual([
      "worker task",
      "[From the project lead]\n\npivot now",
      "[From the project lead]\n\nlater follow-up",
    ]);
  });

  it("allows Lead deliver(..., 'steer') on Codex to steer past a queued lead message and preempt on fallback", async () => {
    const { ws, session } = makeWorkspace("codex");
    const codex = session as NativeSteerSession;
    const lead = { workspaceId: "lead-1", name: "lead", role: "lead" as const };
    await ws.sendMessage("first");

    // Queue a non-urgent lead message while canSteer is temporarily false, then send an urgent steer
    codex.canSteer = false;
    expect(ws.deliver("queued-lead", lead, "[From the project lead]\n\nqueued-lead")).toBe(
      "queued",
    );
    codex.canSteer = true;
    codex.acceptSteer = false;
    expect(ws.deliver("urgent-lead", lead, "[From the project lead]\n\nurgent-lead", "steer")).toBe(
      "steered",
    );
    await tick(20);
    expect(codex.steeredCalls).toHaveLength(1);

    codex.finishNormal();
    await tick(20);
    expect(codex.sent).toEqual(["first", "[From the project lead]\n\nurgent-lead"]);

    codex.finishNormal();
    await tick(20);
    expect(codex.sent).toEqual([
      "first",
      "[From the project lead]\n\nurgent-lead",
      "[From the project lead]\n\nqueued-lead",
    ]);
  });

  it("exposes optional delivery='queue'|'steer' on lead message_session tool defaulting to queue", async () => {
    const messageSession = vi.fn(() => "Sent.");
    const toolset = leadToolset(
      { messageSession } as unknown as PanelApi,
      { id: "proj-1", name: "demo", root: "/tmp", leadWorkspaceId: "lead-1", createdAt: 1 },
      "/tmp/notes",
      [],
    );
    const tool = toolset.tools.find((t) => t.name === "message_session")!;
    expect(tool).toBeDefined();

    await tool.handler({ session_id: "ws-1", message: "normal" });
    await tool.handler({ session_id: "ws-1", message: "urgent", delivery: "steer" });

    expect(messageSession).toHaveBeenNthCalledWith(1, "proj-1", "ws-1", "normal", "queue");
    expect(messageSession).toHaveBeenNthCalledWith(2, "proj-1", "ws-1", "urgent", "steer");
  });

  it("routes selected recipients without interrupting an unrelated agent", async () => {
    const { ws, host, session: alpha } = makeWorkspace("claude");
    const betaInfo = ws.addAgent("Beta", "agy/gemini-4-carbon", "b", "#09f", { backend: "agy" });
    const beta = host.sessions.get(betaInfo.id)!;

    await ws.sendMessage("long work", "Alpha");
    await ws.sendMessage("quick check", "Beta");
    await tick(20);

    expect(alpha.interrupts).toBe(0);
    expect(alpha.sent).toEqual(["long work"]);
    expect(beta.sent).toEqual(["quick check"]);

    await ws.sendMessage("stop and switch", "Alpha");
    await vi.waitFor(() => expect(alpha.sent).toEqual(["long work", "stop and switch"]));
    expect(alpha.interrupts).toBe(1);
    expect(beta.interrupts).toBe(0);
  });

  it("allows Codex default steer past an explicit queue via native turn/steer", async () => {
    const { ws, session } = makeWorkspace("codex");
    const codex = session as NativeSteerSession;

    await ws.sendMessage("first");
    await ws.sendMessage("queued-explicit", undefined, undefined, undefined, undefined, "queue");
    await ws.sendMessage("steer-now");

    expect(codex.steeredCalls).toHaveLength(1);
    expect(codex.steeredCalls[0].message).toBe("steer-now");
    const steerMsg = ws.messages.find((m) => m.content === "steer-now")!;
    expect(steerMsg.steering).toBe(true);
    codex.emit("steered", steerMsg.id);
    expect(steerMsg.status).toBe("done");

    codex.finishNormal();
    await tick(20);
    expect(codex.sent).toEqual(["first", "queued-explicit"]);
  });

  it("preempts an explicit queue on Codex when turn/steer returns false or canSteer is false", async () => {
    // 1) turn/steer rejects (turn not steerable or ended): steer message preempts explicit queue.
    {
      const { ws, session } = makeWorkspace("codex");
      const codex = session as NativeSteerSession;
      await ws.sendMessage("first");
      await ws.sendMessage("queued-explicit", undefined, undefined, undefined, undefined, "queue");
      codex.acceptSteer = false;
      await ws.sendMessage("steer-fallback");
      codex.finishNormal();
      await tick(20);
      expect(codex.sent).toEqual(["first", "steer-fallback"]);
      codex.finishNormal();
      await tick(20);
      expect(codex.sent).toEqual(["first", "steer-fallback", "queued-explicit"]);
    }

    // 2) canSteer === false (e.g. capacityRetry): steer message still preempts explicit queue.
    {
      const { ws, session } = makeWorkspace("codex");
      const codex = session as NativeSteerSession;
      await ws.sendMessage("first");
      await ws.sendMessage("queued-explicit", undefined, undefined, undefined, undefined, "queue");
      codex.canSteer = false;
      await ws.sendMessage("steer-while-retry");
      expect(codex.steeredCalls).toEqual([]);
      codex.canSteer = true;
      codex.finishNormal();
      await tick(20);
      expect(codex.sent).toEqual(["first", "steer-while-retry"]);
      codex.finishNormal();
      await tick(20);
      expect(codex.sent).toEqual(["first", "steer-while-retry", "queued-explicit"]);
    }
  });

  it("leaves no stale priorityQueue or explicitQueue entry when beforePublish throws", async () => {
    const { ws, agent, session } = makeWorkspace("claude");
    const entry = ws.agents.get(agent.id)!;
    await ws.sendMessage("first");

    await expect(
      ws.sendMessage("boom-steer", undefined, undefined, undefined, () => {
        throw new Error("persist failed");
      }),
    ).rejects.toThrow("persist failed");
    await expect(
      ws.sendMessage(
        "boom-queue",
        undefined,
        undefined,
        undefined,
        () => {
          throw new Error("persist failed");
        },
        "queue",
      ),
    ).rejects.toThrow("persist failed");

    expect(entry.priorityQueue ?? []).toEqual([]);
    expect(session.interrupts).toBe(0);
    expect(ws.messages.some((m) => m.content.startsWith("boom-"))).toBe(false);
  });

  it("preempts an explicit queue in the 0ms settlement window after a non-native turn flips idle", async () => {
    const { ws, session } = makeWorkspace("claude");
    await ws.sendMessage("first");
    await ws.sendMessage("queued-explicit", undefined, undefined, undefined, undefined, "queue");

    // Turn ends (isRunning = false, setTimeout(afterTurn, 0) pending) and steer arrives before the timer fires.
    session.finishNormal();
    await ws.sendMessage("steer-in-0ms-window");
    await tick(20);

    expect(session.sent).toEqual(["first", "steer-in-0ms-window"]);
    session.finishNormal();
    await tick(20);
    expect(session.sent).toEqual(["first", "steer-in-0ms-window", "queued-explicit"]);
  });
});

describe("center protocol parity for delivery", () => {
  it("handles default steer, explicit queue, and invalid delivery over LocalWorkspaces", async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-local-steer-"));
    fs.writeFileSync(path.join(baseDir, "config.toml"), "");
    onTestFinished(() => {
      closeHistory(baseDir);
      fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 4 });
    });

    const host = new TestHost();
    class Harness extends LocalWorkspaces {
      constructor() {
        super(baseDir);
        this.hostRegistry.register(host);
      }
      protected broadcastUI() {}
      protected refreshPr() {}
      protected remote() {
        return undefined;
      }
      close() {
        this.closeWorkspaces();
      }
      addWorkspace(w: Workspace) {
        this.workspaces.set(w.id, w);
      }
      dispatch(reply: (v: unknown) => void, msg: Record<string, unknown>) {
        return this.handleWorkspaceMessage(reply, msg, () => true);
      }
    }

    const server = new Harness();
    onTestFinished(() => server.close());

    const ws = new Workspace("ws-local", "demo", "demo", "local", baseDir, server["hostRegistry"]);
    const agent = ws.addAgent("Claude", "claude-fable-5", "c", "#888", { backend: "claude" });
    const session = host.sessions.get(agent.id)!;
    server.addWorkspace(ws);

    const errors: string[] = [];
    const reply = (msg: unknown) => {
      const m = msg as { type?: string; message?: string };
      if (m.type === "error" && m.message) errors.push(m.message);
    };

    void server.dispatch(reply, {
      type: "send_message",
      workspaceId: ws.id,
      content: "first",
    });
    await tick(20);
    expect(session.sent).toEqual(["first"]);

    // Invalid delivery is rejected cleanly without touching the running turn.
    void server.dispatch(reply, {
      type: "send_message",
      workspaceId: ws.id,
      content: "bad",
      delivery: "invalid",
    });
    await tick(20);
    expect(errors).toContain("Invalid delivery mode");
    expect(session.interrupts).toBe(0);

    // Explicit queue does not interrupt.
    void server.dispatch(reply, {
      type: "send_message",
      workspaceId: ws.id,
      content: "queued-later",
      delivery: "queue",
    });
    await tick(20);
    expect(session.interrupts).toBe(0);
    expect(session.sent).toEqual(["first"]);

    // Default (omitted delivery) steers by interrupting and preempting the queue.
    void server.dispatch(reply, {
      type: "send_message",
      workspaceId: ws.id,
      content: "steer-now",
    });
    await tick(25);
    expect(session.interrupts).toBe(1);
    expect(session.sent).toEqual(["first", "steer-now"]);
  });

  it("matches steer and explicit queue semantics across RemoteHost and ExecutionNode (Cloudflare / remote center path)", async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-remote-steer-"));
    fs.writeFileSync(
      path.join(baseDir, "config.toml"),
      '[node]\nid="desktop"\nurl="ws://127.0.0.1/api/node"\ntoken="test-token-1234567890"\n',
    );
    onTestFinished(() => {
      fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 4 });
    });

    const nodeHost = new TestHost();
    const node = new ExecutionNode(baseDir, nodeHost);
    const remote = new RemoteHost("desktop", "Desktop", undefined, () => {});
    const [a, b] = [remote.channel, node["channel"]];

    const makeSocket = () => {
      const sock = new EventEmitter() as EventEmitter & {
        readyState: number;
        peer?: EventEmitter;
        send(data: string): void;
        close(): void;
        terminate(): void;
        ping(): void;
      };
      sock.readyState = 1;
      sock.send = (data: string) => {
        queueMicrotask(() => sock.peer?.emit("message", Buffer.from(data)));
      };
      sock.close = () => {
        if (sock.readyState === 3) return;
        sock.readyState = 3;
        sock.emit("close");
      };
      sock.terminate = () => sock.close();
      sock.ping = () => {};
      return sock;
    };
    const sockA = makeSocket();
    const sockB = makeSocket();
    sockA.peer = sockB;
    sockB.peer = sockA;
    a.attach(sockA);
    b.attach(sockB);
    onTestFinished(() => {
      sockA.close();
      sockB.close();
      node.close();
    });
    await vi.waitFor(() => expect(remote.connected).toBe(true));

    const registry = new HostRegistry();
    registry.register(remote);
    const ws = new Workspace("ws-remote", "demo", "demo", "desktop", baseDir, registry, {
      onNewMessage: () => {},
      onStreamEvent: () => {},
      onMessageDone: () => {},
    });
    const agent = ws.addAgent("Claude", "claude-fable-5", "c", "#888", { backend: "claude" });
    await vi.waitFor(() => expect(nodeHost.sessions.has(agent.id)).toBe(true));
    const remoteSession = nodeHost.sessions.get(agent.id)!;

    await ws.sendMessage("first remote turn");
    await vi.waitFor(() => expect(remoteSession.sent).toEqual(["first remote turn"]));
    remoteSession.emit("event", { kind: "text_delta", content: "remote partial" });
    await vi.waitFor(() =>
      expect(ws.messages.some((m) => m.kind === "agent" && m.content === "remote partial")).toBe(
        true,
      ),
    );

    // Explicit queue stays queued on remote host without interrupting.
    await ws.sendMessage("queued remote", undefined, undefined, undefined, undefined, "queue");
    await tick(20);
    expect(remoteSession.interrupts).toBe(0);
    expect(remoteSession.sent).toEqual(["first remote turn"]);

    // Default steer interrupts remote turn, preserves partial reply, and dispatches immediately.
    const published: Message[] = [];
    await ws.sendMessage("steer remote", undefined, undefined, undefined, (m) => published.push(m));
    expect(published).toHaveLength(1);
    await vi.waitFor(() =>
      expect(remoteSession.sent).toEqual(["first remote turn", "steer remote"]),
    );
    expect(remoteSession.interrupts).toBe(1);
    expect(remoteSession.aborts).toBe(0);
    const firstReply = ws.messages.find((m) => m.kind === "agent")!;
    expect(firstReply.content).toContain("remote partial");
    expect(firstReply.content).toContain("interrupted");
  });
});
