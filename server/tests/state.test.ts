import { expectPrivate, expose } from "./private-files";
import { describe, it, expect, afterEach, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  appendLog,
  closeHistory,
  deleteWorkspaceState,
  historyFile,
  historyOf,
  isLoggedEvent,
  loadAll,
  loadWorkspaceMessages,
  saveIndex,
  saveWorkspace,
} from "../local/workspace/state";
import { HostRegistry } from "agent-team-wire/protocol/host";
import { Message, Workspace, WorkspaceState } from "../core/workspace/workspace";
import { ProjectStore } from "../local/project/store";
import { FakeHost } from "./fakes";

const bases: string[] = [];
function tmpBase(): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-state-"));
  bases.push(base);
  return base;
}
afterEach(() => {
  for (const base of bases.splice(0)) {
    closeHistory(base);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// A row of history.db changed behind the server's back.
function setBody(base: string, id: string, body: string): void {
  const db = new DatabaseSync(historyFile(base));
  db.prepare("update messages set body = ? where session = ? and id = ?").run(body, "ws-1", id);
  db.close();
}

function wsWithRaw(): WorkspaceState {
  return {
    id: "ws-1",
    name: "t",
    project: "p",
    hostId: "local",
    cwd: "/tmp",
    agents: [],
    createdAt: 1,
    messages: [
      {
        id: "m1",
        kind: "agent",
        agentId: "a",
        content: "x",
        timestamp: 1,
        status: "done",
        events: [
          { kind: "thinking", content: "t", raw: { huge: "payload" } },
          {
            kind: "subagent_start",
            content: "",
            raw: { more: 1 },
            subagent: {
              taskId: "task",
              description: "",
              events: [{ kind: "tool_use", content: "Read", raw: { nested: true } }],
            },
          },
        ] as unknown as Message["events"],
      },
    ],
  };
}

describe("loading", () => {
  it("restores the project, lead and its session with the same native Git root", () => {
    const base = tmpBase();
    const cwd = "\\d\\agent-team";
    const expected = process.platform === "win32" ? "D:\\agent-team" : cwd;
    const project = new ProjectStore(base).create("agent-team", cwd);
    const dir = path.join(base, ".agent-team", "cache", "workspaces");
    fs.mkdirSync(dir, { recursive: true });
    const ws = {
      ...wsWithRaw(),
      cwd,
      messages: undefined,
      projectLink: { projectId: project.id, role: "lead" },
      agents: [{ id: "a", model: "m", session: { config: { cwd } } }],
    };
    fs.writeFileSync(path.join(dir, "ws-1.json"), JSON.stringify(ws));
    saveIndex(base, ["ws-1"]);
    const [restored] = loadAll(base);
    expect(new ProjectStore(base).get(project.id)?.root).toBe(expected);
    expect(restored.cwd).toBe(expected);
    expect(restored.agents[0].session.config.cwd).toBe(expected);
  });

  it.each(["{", "null", "{}", '{"workspaceIds":[1]}'])(
    "leaves a damaged index untouched (%s)",
    (data) => {
      const base = tmpBase();
      const file = path.join(base, ".agent-team/cache/index.json");
      saveIndex(base, ["ws-1"]);
      fs.writeFileSync(file, data);
      expect(() => loadAll(base)).toThrow("Unreadable workspace index");
      expect(() => saveIndex(base, [])).toThrow("Unreadable workspace index");
      expect(fs.readFileSync(file, "utf8")).toBe(data);
    },
  );

  it.each(["{", "directory", "agent"])(
    "keeps a workspace with unreadable metadata indexed until repair (%s)",
    (damage) => {
      const base = tmpBase();
      const file = path.join(base, ".agent-team/cache/workspaces/ws-1.json");
      const state = wsWithRaw();
      saveWorkspace(base, state);
      saveWorkspace(base, { ...state, id: "ok" });
      saveIndex(base, ["ok", state.id]);
      const original = fs.readFileSync(file, "utf8");
      if (damage === "directory") {
        fs.unlinkSync(file);
        fs.mkdirSync(file);
      } else {
        fs.writeFileSync(
          file,
          damage === "{" ? damage : JSON.stringify({ ...state, agents: [{ id: "a" }] }),
        );
      }
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(loadAll(base).map((w) => w.id)).toEqual(["ok"]);
        saveIndex(base, ["ok"]);
        if (damage === "directory") fs.rmdirSync(file);
        fs.writeFileSync(file, original);
        expect(loadAll(base).find((w) => w.id === state.id)?.messages).toHaveLength(1);
        deleteWorkspaceState(base, state.id);
        saveIndex(base, ["ok"]);
        expect(loadAll(base).map((w) => w.id)).toEqual(["ok"]);
      } finally {
        log.mockRestore();
      }
    },
  );

  it.each([null, false, 0, "bad"])(
    "keeps unreadable history unloaded during a full save with metadata messages=%j",
    (messages) => {
      const base = tmpBase();
      const state = wsWithRaw();
      state.messages!.push({ ...state.messages![0], id: "m2", content: "kept" });
      saveWorkspace(base, state);
      saveIndex(base, [state.id]);
      const file = path.join(base, ".agent-team/cache/workspaces/ws-1.json");
      fs.writeFileSync(file, JSON.stringify({ ...state, messages }));
      setBody(base, "m1", "{");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const hosts = new HostRegistry();
        hosts.register(new FakeHost());
        const ws = Workspace.fromState(loadAll(base)[0], hosts);
        expect(ws.messagesLoaded).toBe(false);
        expect(saveWorkspace(base, ws.getState(), "all")).toBe(false);
        closeHistory(base);
        setBody(base, "m1", JSON.stringify(state.messages![0]));
        expect(loadAll(base)[0].messages?.map((m) => m.id)).toEqual(["m1", "m2"]);
      } finally {
        log.mockRestore();
      }
    },
  );

  it("refuses a workspace file that still holds its messages, and leaves it as it is", () => {
    const base = tmpBase();
    const dir = path.join(base, ".agent-team", "cache", "workspaces");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "ws-1.json");
    const text = JSON.stringify(wsWithRaw());
    fs.writeFileSync(file, text);
    saveIndex(base, ["ws-1"]);
    expect(() => loadAll(base)).toThrow("still holds its messages, from before history.db");
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("keeps any text as it was", () => {
    const base = tmpBase();
    const ws = wsWithRaw();
    ws.messages![0].content = 'line one\nline "two"\n\n中文';
    saveWorkspace(base, ws);
    closeHistory(base);
    expect(loadWorkspaceMessages(base, "ws-1")[0].content).toBe('line one\nline "two"\n\n中文');
  });
});

describe("saving a history", () => {
  const msg = (id: string, content: string): Message => ({
    id,
    kind: "user",
    agentId: null,
    content,
    timestamp: 1,
    status: "done",
  });
  const stored = (base: string) => {
    closeHistory(base);
    return historyOf(base)
      .load("ws-1")
      .map((m) => `${m.id}:${m.content}`);
  };

  it("writes what a failed save left out the next time", () => {
    const base = tmpBase();
    const messages = [msg("a", "one"), msg("b", "two")];
    const ws = { ...wsWithRaw(), messages };
    saveWorkspace(base, ws);
    // A full disk: SQLite rolls the transaction back by itself.
    const db = new DatabaseSync(historyFile(base));
    const pages = (db.prepare("pragma page_count").get() as { page_count: number }).page_count;
    db.close();
    const history = historyOf(base) as unknown as { db: DatabaseSync };
    history.db.exec(`pragma max_page_count = ${pages}`);
    messages[0].content = "one, edited";
    messages.push(msg("c", "x".repeat(200_000)));
    expect(() => saveWorkspace(base, ws, new Set(["a"]))).toThrow(/full/);
    history.db.exec("pragma max_page_count = 1073741823");
    // Named again, as the server does after a failed save.
    saveWorkspace(base, ws, new Set(["a"]));
    expect(stored(base)).toEqual(["a:one, edited", "b:two", `c:${"x".repeat(200_000)}`]);
  });

  it("leaves the whole history in history.db itself when closed", () => {
    const base = tmpBase();
    saveWorkspace(base, { ...wsWithRaw(), messages: [msg("a", "one")] });
    closeHistory(base);
    const wal = `${historyFile(base)}-wal`;
    expect(fs.existsSync(wal) ? fs.statSync(wal).size : 0).toBe(0);
  });

  it("writes the messages named as changed, the new ones, and drops the removed", () => {
    const base = tmpBase();
    const messages = [msg("a", "one"), msg("b", "two")];
    const ws = { ...wsWithRaw(), messages };
    expect(saveWorkspace(base, ws)).toBe(true);
    messages[0].content = "one, edited";
    messages[1].content = "two, edited";
    messages.push(msg("c", "three"));
    expect(saveWorkspace(base, ws, new Set(["b"]))).toBe(true);
    expect(stored(base)).toEqual(["a:one", "b:two, edited", "c:three"]);
    // Nothing named, nothing new: nothing written.
    expect(saveWorkspace(base, ws, new Set())).toBe(false);
    // Compared one by one, what was missed is written too.
    expect(saveWorkspace(base, ws, "all")).toBe(true);
    expect(saveWorkspace(base, ws, "all")).toBe(false);
    messages.splice(1, 1);
    messages.push(msg("d", "four"));
    expect(saveWorkspace(base, ws, new Set())).toBe(true);
    expect(stored(base)).toEqual(["a:one, edited", "c:three", "d:four"]);
  });
});

describe("unloaded workspaces", () => {
  it("keeps the on-disk history when a state without messages is saved", () => {
    const base = tmpBase();
    const ws = wsWithRaw();
    saveWorkspace(base, ws);
    saveIndex(base, ["ws-1"]);

    saveWorkspace(base, { ...ws, messages: undefined, archivedAt: 42 });
    const loaded = loadAll(base);
    expect(loaded[0].archivedAt).toBe(42);
    expect(loaded[0].messages).toBeUndefined();
    expect(loadWorkspaceMessages(base, "ws-1")).toHaveLength(1);
  });

  it("deleting a workspace removes its files and log directory", () => {
    const base = tmpBase();
    saveWorkspace(base, wsWithRaw());
    appendLog(base, "ws-1", { hello: 1 });
    const logDir = path.join(base, ".agent-team", "logs", "ws-1");
    expect(fs.existsSync(logDir)).toBe(true);
    deleteWorkspaceState(base, "ws-1");
    expect(fs.existsSync(logDir)).toBe(false);
    expect(loadWorkspaceMessages(base, "ws-1")).toEqual([]);
    expect(fs.readdirSync(path.join(base, ".agent-team", "cache", "workspaces"))).toEqual([]);
    closeHistory(base);
    expect(loadWorkspaceMessages(base, "ws-1")).toEqual([]);
  });

  it("saving an unloaded workspace never touches its history, even one it could not read", () => {
    const base = tmpBase();
    saveWorkspace(base, wsWithRaw());
    setBody(base, "m1", '{"id":"m1","cont');
    saveWorkspace(base, { ...wsWithRaw(), messages: undefined, archivedAt: 1 });
    const db = new DatabaseSync(historyFile(base));
    expect(db.prepare("select body from messages").get()).toEqual({ body: '{"id":"m1","cont' });
    db.close();
  });

  it("state files are private to the user", () => {
    const base = tmpBase();
    saveWorkspace(base, wsWithRaw());
    const file = path.join(base, ".agent-team", "cache", "workspaces", "ws-1.json");
    const db = historyFile(base);
    saveIndex(base, ["ws-1"]);
    const index = path.join(path.dirname(db), "index.json");
    expectPrivate(file, index, db, db + "-wal", db + "-shm");
    closeHistory(base);
    for (const f of [file, index, db]) expose(f);
    expect(loadAll(base)).toHaveLength(1);
    expectPrivate(file, index, db, db + "-wal", db + "-shm");
  });

  it("repairs existing SQLite side files when reopening a history", () => {
    const base = tmpBase();
    saveWorkspace(base, wsWithRaw());
    const db = historyFile(base);
    const reader = new DatabaseSync(db, { readOnly: true });
    try {
      reader.prepare("select count(*) from messages").get();
      closeHistory(base);
      expose(db + "-wal");
      expose(db + "-shm");
      historyOf(base);
      expectPrivate(db, db + "-wal", db + "-shm");
    } finally {
      reader.close();
    }
  });

  it("an unreadable history is an error, not an empty one", () => {
    const base = tmpBase();
    saveWorkspace(base, wsWithRaw());
    setBody(base, "m1", '{"id":"m1","cont');
    expect(() => loadWorkspaceMessages(base, "ws-1")).toThrow();
    expect(loadWorkspaceMessages(base, "ws-2")).toEqual([]);
  });

  it("loading scrubs account tokens older builds saved, and makes the file private", () => {
    const base = tmpBase();
    const dir = path.join(base, ".agent-team", "cache", "workspaces");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "ws-1.json");
    const ws = wsWithRaw();
    ws.agents = [
      {
        id: "a",
        name: "A",
        model: "m",
        avatar: "",
        color: "",
        isDefault: true,
        session: {
          sessionId: null,
          config: { cwd: "/tmp", providerEnv: { ANTHROPIC_AUTH_TOKEN: "sk-old" } },
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
            turns: 0,
            duration_ms: 0,
          },
        },
      },
    ];
    delete ws.messages;
    fs.writeFileSync(file, JSON.stringify(ws), { mode: 0o664 });
    expose(file);
    saveIndex(base, ["ws-1"]);
    loadAll(base);
    expect(fs.readFileSync(file, "utf-8")).not.toContain("sk-old");
    expectPrivate(file);
  });
});

describe("stream log", () => {
  it("keeps a thinking block's start and end markers, not its fragments", () => {
    expect(isLoggedEvent({ kind: "thinking_delta", content: "" })).toBe(true);
    expect(isLoggedEvent({ kind: "thinking_delta", content: "", durationMs: 900 })).toBe(true);
    expect(isLoggedEvent({ kind: "thinking_delta", content: "Hm" })).toBe(false);
    expect(isLoggedEvent({ kind: "thinking", content: "Hm" })).toBe(true);
  });
});
