// The real Server in-process over a seeded data dir. The Claude SDK is a fake
// that records the options each query starts with and the prompts sent to it,
// and yields only the frames a test emits, so no CLI is spawned; the quota
// probe is stubbed so no API request is made.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import WebSocket from "ws";
import { FakeHost } from "./fakes";
import type { Message, WorkspaceState, AgentState } from "../core/workspace/workspace";
import type { Project } from "../core/project/project";
import type { Objective } from "../core/project/objectives";

vi.mock("../../node/src/quota", () => ({
  QuotaMonitor: class {
    entries = [];
    refreshIfStale() {}
    invalidate() {}
    noteCodex() {}
  },
}));

import { Server } from "../../scripts/local-center";
import { ProjectManager } from "../core/project/manager";
import { closeHistory, historyOf, saveIndex, saveWorkspace } from "../local/workspace/state";
import { ClaudeSession, MCP_TEXT_LIMIT } from "../../node/src/session/claude";
import { CodexSession } from "../../node/src/session/codex";
import type { RpcMessage } from "../../node/src/session/codex-rpc";

interface FakeTool {
  name: string;
  handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
}
interface Launch {
  cwd: string | undefined;
  model?: string;
  effort?: string;
  panel?: { instructions: string; tools: FakeTool[] };
  env?: Record<string, string | undefined>;
  options: Record<string, unknown>;
  prompts: string[];
  emit: (frame: unknown) => void;
}

let launches: Launch[] = [];
const ENV_KEYS = ["HOME", "https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"];
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  // Keys are restored one by one: replacing process.env itself detaches it
  // from the real environment os.homedir() reads.
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"]) delete process.env[k];
  launches = [];
  ClaudeSession.sdk = {
    query: ({
      prompt,
      options,
    }: {
      prompt: AsyncIterable<{ message: { content: string } }>;
      options: Record<string, unknown>;
    }) => {
      const servers = options.mcpServers as Record<string, Launch["panel"]> | undefined;
      const frames: unknown[] = [];
      let wake = () => {};
      let closed = false;
      const launch: Launch = {
        cwd: options.cwd as string | undefined,
        model: options.model as string | undefined,
        effort: options.effort as string | undefined,
        panel: servers?.panel,
        env: options.env as Launch["env"],
        options,
        prompts: [],
        emit: (frame) => {
          frames.push(frame);
          wake();
        },
      };
      launches.push(launch);
      void (async () => {
        for await (const m of prompt) launch.prompts.push(m.message.content);
      })();
      const next = async (): Promise<IteratorResult<unknown>> => {
        while (!frames.length && !closed) await new Promise<void>((r) => (wake = r));
        return closed ? { value: undefined, done: true } : { value: frames.shift(), done: false };
      };
      return {
        [Symbol.asyncIterator]: () => ({ next }),
        close: () => {
          closed = true;
          wake();
        },
        supportedCommands: () => Promise.resolve([]),
        stopTask: () => Promise.resolve(),
        getContextUsage: () => Promise.resolve(null),
        interrupt: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: (o: { instructions: string; tools: FakeTool[] }) => ({
      instructions: o.instructions,
      tools: o.tools,
    }),
    tool: (name: string, _d: string, _s: unknown, handler: FakeTool["handler"]) => ({
      name,
      handler,
    }),
  } as unknown as typeof ClaudeSession.sdk;
});

afterEach(() => {
  ClaudeSession.sdk = null;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
};

function agent(id: string, name: string, cwd: string): AgentState {
  return {
    id,
    name,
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

const HISTORY: Message[] = [
  { id: "h1", kind: "user", agentId: null, content: "old prompt", timestamp: 1000, status: "done" },
  {
    id: "h2",
    kind: "agent",
    agentId: "a-w",
    content: "old reply",
    timestamp: 1001,
    status: "done",
  },
];

// A project "demo" with its lead, one archived worker with history, one live
// worker, and a workspace still linked to a project that no longer exists.
// livePaused, orphanPaused: ms from now (past or future) to the reset the
// live worker's and the orphan's pending rate-limit retries wait for (the
// orphan's is the live one's unless given); liveQueued: a message still queued
// for the live worker.
function seed(
  opts: {
    leadArchived?: boolean;
    livePaused?: number;
    orphanPaused?: number;
    liveQueued?: boolean;
    liveCodex?: boolean;
  } = {},
) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-server-projects-"));
  const root = path.join(base, "repo");
  const web = path.join(base, "web");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(web, { recursive: true });
  fs.mkdirSync(path.join(base, "home"));
  fs.writeFileSync(path.join(web, "index.html"), "<html></html>");
  fs.writeFileSync(path.join(base, "config.toml"), "");
  process.env.HOME = path.join(base, "home");

  const pdir = path.join(base, ".agent-team", "projects", "proj-1");
  fs.mkdirSync(path.join(pdir, "notes"), { recursive: true });
  const project: Project = {
    id: "proj-1",
    name: "demo",
    root,
    leadWorkspaceId: "ws-lead",
    createdAt: 1,
  };
  fs.writeFileSync(path.join(pdir, "project.json"), JSON.stringify(project));
  fs.mkdirSync(path.join(pdir, "objectives", "core"), { recursive: true });
  fs.writeFileSync(
    path.join(pdir, "objectives", "core", "o.toml"),
    'title = "o"\ngoal = "g"\nsessions = ["ws-w", "ws-live"]\n',
  );

  const now = Date.now();
  const paused = (ms?: number) =>
    ms !== undefined && { pausedUntil: now + ms, lastPrompt: "carry on" };
  const cache = path.join(base, ".agent-team", "cache");
  fs.mkdirSync(path.join(cache, "workspaces"), { recursive: true });
  const states: WorkspaceState[] = [
    {
      id: "ws-lead",
      name: "demo · lead",
      project: "repo",
      hostId: "local",
      cwd: root,
      agents: [agent("a-lead", "Lead", root)],
      createdAt: 1,
      archivedAt: opts.leadArchived ? 5 : null,
      messages: [],
      projectLink: { projectId: "proj-1", role: "lead" },
    },
    {
      id: "ws-w",
      name: "worker",
      project: "repo",
      hostId: "local",
      cwd: root,
      agents: [agent("a-w", "Worker", root)],
      createdAt: 1,
      archivedAt: 5,
      messages: HISTORY,
      projectLink: { projectId: "proj-1", role: "worker" },
    },
    {
      id: "ws-live",
      name: "live",
      project: "repo",
      hostId: "local",
      cwd: root,
      agents: [
        {
          ...agent("a-live", "Live", root),
          ...paused(opts.livePaused),
          ...(opts.liveCodex && {
            model: "gpt-6-astra",
            session: {
              sessionId: null,
              config: { cwd: root, backend: "codex" as const, model: "gpt-6-astra" },
              usage: agent("a-live", "Live", root).session.usage,
            },
          }),
        },
      ],
      createdAt: now,
      messages: opts.liveQueued
        ? [
            {
              id: "q1",
              kind: "user",
              agentId: null,
              content: "go on",
              timestamp: now,
              status: "queued",
              queuedFor: "a-live",
              queuedPrompt: "go on",
            },
          ]
        : [],
      projectLink: { projectId: "proj-1", role: "worker" },
    },
    {
      id: "ws-orphan",
      name: "orphan",
      project: "repo",
      hostId: "local",
      cwd: root,
      agents: [{ ...agent("a-o", "O", root), ...paused(opts.orphanPaused ?? opts.livePaused) }],
      createdAt: now,
      messages: [],
      projectLink: { projectId: "proj-gone", role: "worker" },
    },
  ];
  for (const s of states) saveWorkspace(base, s);
  saveIndex(
    base,
    states.map((s) => s.id),
  );
  closeHistory(base);
  return { base, root, web };
}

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
  const send = (msg: Record<string, unknown>) => ws.send(JSON.stringify(msg));
  const stop = () => {
    ws.close();
    server.close();
  };
  return { server, port, frames, send, stop };
}

// A workspace as saved: what it is, and its history.
const readState = (base: string, id: string): WorkspaceState => {
  const dir = path.join(base, ".agent-team", "cache", "workspaces");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf-8")) as WorkspaceState;
  const messages = historyOf(base).load(id);
  closeHistory(base);
  return { ...meta, messages };
};

describe("conversation tasks", () => {
  it("finishes an interrupted promotion without duplicating the task project", async () => {
    const { base, web } = seed();
    let s = await start(base, web);
    try {
      s.send({ type: "create_task", hostId: "local", model: "claude-opus-5-5", name: "Upgrade" });
      await until(() => s.frames.some((f) => f.type === "workspace_created"), "task");
      const workspace = s.frames.find((f) => f.type === "workspace_created")!
        .workspace as WorkspaceState;
      s.stop();
      const partial: Project = {
        id: "proj-interrupted",
        hostId: "local",
        name: "Study",
        root: "",
        leadWorkspaceId: workspace.id,
        taskProject: true,
        createdAt: 1,
      };
      const dir = path.join(base, ".agent-team", "projects", partial.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(partial));
      s = await start(base, web);
      const initial = s.frames.find((f) => f.type === "init")!.projects as Project[];
      expect(initial.filter((p) => p.taskProject)).toEqual([]);
      s.send({ type: "promote_task", workspaceId: workspace.id, name: "Study" });
      await until(() => s.frames.some((f) => f.type === "project_updated"), "promotion");
      expect(s.server["projects"].list().filter((p) => p.taskProject)).toMatchObject([partial]);
      expect(readState(base, workspace.id).projectLink).toEqual({
        projectId: partial.id,
        role: "lead",
      });
    } finally {
      s.stop();
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("routes workers both ways and keeps reporting private until granted", async () => {
    const { base, web } = seed();
    const { server, frames, send, stop } = await start(base, web);
    const register = (id: string, connected: boolean, taskChat: boolean) => {
      const host = new FakeHost();
      Object.defineProperties(host, { id: { value: id }, connected: { value: connected } });
      vi.spyOn(host, "getInfo").mockReturnValue({
        id,
        label: id,
        type: "local",
        connected,
        taskChat,
      });
      server["hostRegistry"].register(host);
      return host;
    };
    const desk = register("desk", true, true);
    register("gone", false, true);
    register("plain", true, false);
    const create = { type: "create_task", hostId: "local", model: "claude-opus-5-5" };
    const rows = () =>
      frames
        .filter((f) => f.type === "workspace_created")
        .map((f) => f.workspace as WorkspaceState);
    const errors = () => frames.filter((f) => f.type === "error").map((f) => f.message);
    const promote = async (hostId: string, name: string) => {
      const index = rows().length;
      send({ ...create, hostId, name });
      await until(() => rows().length > index, name);
      const workspaceId = rows()[index].id;
      send({ type: "promote_task", workspaceId, name });
      const project = () =>
        frames.find((f) => f.type === "project_updated" && (f.project as Project).name === name)
          ?.project as Project | undefined;
      await until(() => !!project(), "promotion");
      return project()!;
    };
    try {
      const project = await promote("local", "Study");
      const projectId = project.id;
      const request = { ...create, hostId: "desk", name: "Helper", projectId };
      send(request);
      await until(() => rows().length === 2, "desk worker");
      expect(rows()[1]).toMatchObject({
        task: true,
        cwd: "",
        hostId: "desk",
        projectLink: { projectId, role: "worker", unreported: true },
      });
      expect(rows()[1].messages?.filter((m) => m.kind !== "system")).toEqual([]);
      const helper = desk.lastSession!.panelTools!;
      expect(helper.workerReporting).toBe(false);
      for (const name of ["report_progress", "start_task", "list_devices"])
        expect(helper.tools.map((t) => t.name)).not.toContain(name);
      const invalid = ["mars", "gone", "plain"];
      for (const hostId of invalid) send({ ...request, hostId });
      send({ ...request, projectId: "proj-1" });
      await until(() => errors().length === 4, "device and project refusals");
      expect(errors()).toEqual([
        ...invalid.map(() => "Conversation device unavailable"),
        "This project cannot add a task on that device",
      ]);
      const lead = server["workspaces"].get(project.leadWorkspaceId!)!;
      const tools = server["projects"].toolsFor(lead)!.tools;
      const tool = (name: string) => tools.find((t) => t.name === name)!;
      const devices = JSON.parse(await tool("list_devices").handler({})) as { id: string }[];
      expect(devices.map((d) => d.id)).toEqual(["local", "desk"]);
      const delegate = (host_id: string) =>
        tool("start_task").handler({ name: "DeskWork", prompt: "On the desk", host_id });
      for (const id of [...invalid, ""]) await expect(delegate(id)).rejects.toThrow();
      expect(rows()).toHaveLength(2);
      await delegate("desk");
      await until(() => rows().length === 3 && !!desk.lastSession?.sent.length, "desk assignment");
      const worker = rows()[2];
      expect(worker.projectLink).toEqual({ projectId, role: "worker" });
      expect(desk.lastSession!.sent).toEqual(["[From the project lead]\n\nOn the desk"]);
      const listed = JSON.parse(await tool("list_tasks").handler({})) as unknown;
      expect(listed).toEqual([expect.objectContaining({ id: worker.id, device: "desk" })]);
      const report = desk.lastSession!.panelTools!.tools.find((t) => t.name === "report_progress")!;
      const leadLink = lead.projectLink!;
      lead.projectLink = undefined;
      expect(server["projects"].toolsFor(server["workspaces"].get(worker.id)!)).toBeNull();
      await expect(report.handler({ text: "detached" })).rejects.toThrow(
        "Task permissions changed",
      );
      lead.projectLink = leadLink;
      expect(await report.handler({ text: "scope changed" })).toBe("Sent to the lead.");
      expect(
        lead.messages.some(
          (m) => m.from?.workspaceId === worker.id && m.content.includes("scope changed"),
        ),
      ).toBe(true);
      server["projects"].setReporting(worker.id, false);
      await expect(report.handler({ text: "late" })).rejects.toThrow("Task permissions changed");
      const remote = await promote("desk", "Remote");
      send({ ...create, name: "Nearby", projectId: remote.id });
      await until(() => rows().length === 5, "reverse assignment");
      expect(rows()[4]).toMatchObject({
        hostId: "local",
        projectLink: { projectId: remote.id, role: "worker", unreported: true },
      });
      send({ type: "archive_project", projectId: remote.id });
      send({ ...create, name: "Late", projectId: remote.id });
      await until(() => errors().length === 5, "archived project refusal");
      expect(errors()[4]).toBe("This project cannot add a task on that device");
      expect(rows()).toHaveLength(5);
    } finally {
      stop();
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 20000);

  it("resumes a private conversation, promotes it in place and restricts project tools", async () => {
    const { base, web } = seed();
    const model = "claude-opus-5-5";
    const create = { type: "create_task", hostId: "local", model, name: "Personal" };
    let s = await start(base, web);
    const rows = () =>
      s.frames
        .filter((f) => f.type === "workspace_created")
        .map((f) => f.workspace as WorkspaceState);
    const init = () => s.frames.find((f) => f.type === "init")!;
    try {
      expect(init().hosts).toContainEqual(expect.objectContaining({ id: "local", taskChat: true }));
      s.send({ ...create, model: "codex" });
      s.send({ ...create, effort: "unsupported" });
      s.send({ ...create, hostId: "other" });
      s.send({ ...create, effort: "low" });
      await until(() => rows().length === 1, "task");
      expect(rows()).toHaveLength(1);
      expect(s.frames.filter((f) => f.type === "error")).toHaveLength(3);
      const [{ id, agents }] = rows();
      expect(rows()[0]).toMatchObject({ task: true, cwd: "", hostId: "local" });
      expect(rows()[0].projectLink).toBeUndefined();
      const who = agents[0].id;
      s.send({
        type: "add_agent",
        workspaceId: id,
        name: "Friend",
        avatar: "f",
        color: "blue",
        model,
      });
      await until(
        () => s.frames.some((f) => f.type === "agent_added" && f.workspaceId === id),
        "peer",
      );
      for (const suffix of ["file", "file/raw", "diff"]) {
        const res = await fetch(
          "http://127.0.0.1:" + s.port + "/api/" + suffix + "?ws=" + id + "&path=.",
        );
        expect(res.status).toBe(404);
      }
      s.send({ type: "send_message", workspaceId: id, content: "private @one.txt" });
      await until(
        () => launches.some((l) => l.prompts.some((p) => p.includes("private"))),
        "private prompt",
      );
      const first = launches.find((l) => l.prompts.some((p) => p.includes("private")))!;
      expect(first.prompts.join("")).toContain("@one.txt");
      expect(first.cwd).toContain(path.join(base, ".agent-team", "tasks"));
      expect(first.options).toMatchObject({
        effort: "low",
        permissionMode: "bypassPermissions",
        settingSources: ["user", "project", "local"],
      });
      s.stop();
      const saved = readState(base, id);
      expect(saved.agents[0].session.config).toMatchObject({
        effort: "low",
        task: true,
        cwd: "",
        backend: "claude",
      });
      saved.agents[0].session.sessionId = "original-thread";
      saveWorkspace(base, saved);
      closeHistory(base);
      s = await start(base, web);
      expect(
        (init().workspaces as WorkspaceState[]).find((w) => w.id === id)?.projectLink,
      ).toBeUndefined();
      const promote = { type: "promote_task", workspaceId: id, name: "Study" };
      s.send(promote);
      s.send(promote);
      await until(
        () =>
          s.frames.some((f) => f.type === "project_updated" && (f.project as Project).taskProject),
        "promotion",
      );
      const project = s.frames.find(
        (f) => f.type === "project_updated" && (f.project as Project).taskProject,
      )!.project as Project;
      expect(project.leadWorkspaceId).toBe(id);
      expect(rows()).toEqual([]);
      s.send({ ...create, name: "Manual", projectId: project.id });
      await until(() => rows().length === 1, "manual worker");
      expect(rows()[0].projectLink).toMatchObject({
        role: "worker",
        projectId: project.id,
        unreported: true,
      });
      s.send({ type: "send_message", workspaceId: id, content: "lead prompt" });
      await until(
        () => launches.some((l) => l.prompts.some((p) => p.includes("lead prompt"))),
        "leader prompt",
      );
      const lead = launches.find((l) => l.prompts.some((p) => p.includes("lead prompt")))!;
      expect(lead.options).toMatchObject({
        resume: "original-thread",
        cwd: first.cwd,
        permissionMode: "bypassPermissions",
      });
      const tools = lead.panel!.tools;
      expect(tools.map((t) => t.name)).toContain("start_task");
      expect(tools.map((t) => t.name)).toContain("list_devices");
      expect(lead.options.tools).toBeUndefined();
      expect(tools.map((t) => t.name)).not.toEqual(expect.arrayContaining(["read_session"]));
      expect(
        tools.some((t) =>
          ["send_file", "query_history", "search_history", "start_session"].includes(t.name),
        ),
      ).toBe(false);
      const note = tools.find((t) => t.name === "project_notes")!;
      await note.handler({ file: "shared/tip.md", content: "The shared note" });
      const view = (ref: string, raw = false) =>
        fetch(
          `http://127.0.0.1:${s.port}/api/file${raw ? "/raw" : ""}?project=${project.id}&path=${encodeURIComponent(ref)}`,
        );
      expect(await (await view("notes")).json()).toMatchObject({
        kind: "dir",
        entries: [{ name: "shared", dir: true, size: 0 }],
      });
      expect(await (await view("notes/shared/tip.md")).json()).toMatchObject({
        kind: "text",
        content: "The shared note",
      });
      for (const ref of [
        ".",
        "config.toml",
        "notes/../project.json",
        "notes/shared/../../project.json",
      ])
        expect((await view(ref)).ok).toBe(false);
      expect((await view("notes/shared/tip.md", true)).ok).toBe(false);
      const result = await tools
        .find((t) => t.name === "start_task")!
        .handler({ name: "Automatic", prompt: "Just the assignment" });
      expect(result.content[0].text).toContain("Started task");
      await until(() => rows().length === 2, "lead worker");
      expect(rows()[1].projectLink).toEqual({ role: "worker", projectId: project.id });
      s.stop();
      const state = readState(base, id);
      expect(state.agents.map((a) => a.id)).toEqual([who, expect.any(String)]);
      expect(state.messages?.some((m) => m.content === "private @one.txt")).toBe(true);
      s = await start(base, web);
      expect((init().projects as Project[]).filter((p) => p.taskProject)).toMatchObject([
        { id: project.id, leadWorkspaceId: id },
      ]);
      expect((init().workspaces as WorkspaceState[]).filter((w) => w.task)).toHaveLength(3);
      s.send({ type: "delete_project", projectId: project.id });
      await until(() => s.frames.some((f) => f.type === "project_deleted"), "remove project");
      s.stop();
      expect(readState(base, id).projectLink).toBeUndefined();
      expect(readState(base, id).messages?.some((m) => m.content === "private @one.txt")).toBe(
        true,
      );
      s = await start(base, web);
      expect(
        (init().workspaces as WorkspaceState[]).filter((w) => w.task && !w.projectLink),
      ).toHaveLength(3);
    } finally {
      s.stop();
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 20000);
});

describe("server restart with projects", () => {
  it.each(["index", "metadata", "duplicate lead"])(
    "refuses to delete a project with damaged membership (%s)",
    async (damage) => {
      const { base, web } = seed();
      const file = path.join(
        base,
        ".agent-team/cache",
        damage === "index" ? "index.json" : "workspaces/ws-live.json",
      );
      if (damage === "duplicate lead") {
        const state = readState(base, "ws-live");
        state.projectLink!.role = "lead";
        saveWorkspace(base, state);
        closeHistory(base);
      }
      const original = fs.readFileSync(file, "utf8");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { send, frames, stop } = await start(base, web);
      try {
        if (damage !== "duplicate lead") fs.writeFileSync(file, "{");
        send({ type: "delete_project", projectId: "proj-1" });
        await until(
          () => frames.some((frame) => frame.type === "error" || frame.type === "project_deleted"),
          "project deletion",
        );
        expect(frames.some((frame) => frame.type === "error")).toBe(true);
        expect(
          frames.some(
            (frame) => frame.type === "project_deleted" || frame.type === "workspace_deleted",
          ),
        ).toBe(false);
        expect(fs.existsSync(path.join(base, ".agent-team/cache/workspaces/ws-lead.json"))).toBe(
          true,
        );
      } finally {
        fs.writeFileSync(file, original);
        stop();
        log.mockRestore();
        await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  );

  it("releases recovered user steering and leaves the orphan detached during a reporting switch", async () => {
    const { base, web } = seed({ orphanPaused: 60_000 });
    const state = readState(base, "ws-orphan");
    const stale = { workspaceId: "old", name: "old lead", role: "lead" as const };
    state.agents[0].delivered = { id: "sent", replies: [] };
    const queued: Message = {
      ...HISTORY[0],
      id: "queued",
      status: "queued",
      queuedFor: state.agents[0].id,
      queuedPrompt: "user",
      steering: true,
    };
    state.messages = [
      { ...HISTORY[0], id: "sent", from: stale },
      { ...queued, id: "stale", queuedPrompt: "stale", from: stale },
      queued,
    ];
    saveWorkspace(base, state);
    closeHistory(base);
    const db = historyOf(base);
    const load = db.load.bind(db);
    const unreadable = vi.spyOn(db, "load").mockImplementation((id) => {
      if (id === state.id) throw Error("temporarily unreadable");
      return load(id);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { send, frames, stop } = await start(base, web);
    try {
      unreadable.mockRestore();
      send({ type: "set_reporting", workspaceId: state.id, reports: false });
      await until(
        () => frames.some((frame) => frame.type === "workspace_updated"),
        "recovered workspace",
      );
    } finally {
      stop();
      log.mockRestore();
    }
    try {
      const saved = readState(base, state.id);
      expect(saved.projectLink).toBeUndefined();
      expect(saved.agents[0].pausedUntil).toBeUndefined();
      expect(saved.agents[0].delivered?.answered).toBe(true);
      expect(saved.messages?.map((m) => m.id)).toEqual(["sent", "queued"]);
      expect(saved.messages?.[1].steering).toBeUndefined();
    } finally {
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("retains a legacy worker's thread, archive, attachment and paused queue across two restarts", async () => {
    const { base, web } = seed({ livePaused: 3600_000, liveQueued: true });
    const image = { name: "legacy.png", url: "uploads/legacy.png" };
    const bytes = Buffer.from("legacy attachment");
    const archived = readState(base, "ws-w");
    const live = readState(base, "ws-live");
    try {
      fs.mkdirSync(path.join(base, "uploads"), { recursive: true });
      fs.writeFileSync(path.join(base, image.url), bytes);
      archived.messages![0].images = [image];
      archived.agents[0].session.sessionId = "existing-thread";
      archived.projectLink!.unreported = true;
      saveWorkspace(base, archived);
      closeHistory(base);

      for (let restart = 0; restart < 2; restart++) {
        const { frames, send, stop, port } = await start(base, web);
        try {
          const init = frames.find((f) => f.type === "init")!;
          expect(init.projects).toMatchObject([
            {
              id: "proj-1",
              leadWorkspaceId: "ws-lead",
              objectives: [{ id: "core/o", sessions: ["ws-w", "ws-live"] }],
            },
          ]);
          expect(init.workspaces).toContainEqual(
            expect.objectContaining({
              id: archived.id,
              projectLink: archived.projectLink,
              archivedAt: archived.archivedAt,
            }),
          );
          send({ type: "load_messages", workspaceId: archived.id });
          const page = () =>
            frames.find((f) => f.type === "workspace_messages" && f.workspaceId === archived.id);
          await until(() => !!page(), "archived page");
          expect(page()!.messages).toMatchObject(archived.messages!);
          const response = await fetch(`http://127.0.0.1:${port}/${image.url}`);
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
          expect(launches).toHaveLength(0);
        } finally {
          stop();
        }
        expect(readState(base, archived.id).agents[0].session.sessionId).toBe("existing-thread");
        expect(readState(base, live.id).messages).toEqual(live.messages);
      }
    } finally {
      closeHistory(base);
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("re-attaches the panel tools and delivers to an archived worker without losing its history", async () => {
    const { base, root, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    try {
      const init = frames.find((f) => f.type === "init")!;
      const infos = init.workspaces as Array<{
        id: string;
        projectLink?: unknown;
        archivedAt: number | null;
      }>;
      // Idle far past archive_after_days, but a lead is never auto-archived.
      expect(infos.find((w) => w.id === "ws-lead")).toMatchObject({
        projectLink: { projectId: "proj-1", role: "lead" },
        archivedAt: null,
      });
      expect(infos.find((w) => w.id === "ws-orphan")!.projectLink).toBeUndefined();
      expect((init.projects as Project[]).map((p) => p.id)).toEqual(["proj-1"]);

      send({ type: "send_message", workspaceId: "ws-lead", content: "hello" });
      await until(() => launches.length === 1, "lead query");
      const lead = launches[0].panel;
      expect(lead, "lead launched without the panel MCP server after restart").toBeDefined();
      expect(lead!.instructions).toContain('project "demo"');
      // Past the 2048 characters the CLI would cut them at.
      expect(lead!.instructions.length).toBeGreaterThan(2048);
      expect(launches[0].env?.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH).toBe(String(MCP_TEXT_LIMIT));
      const tools = Object.fromEntries(lead!.tools.map((t) => [t.name, t]));
      expect(Object.keys(tools)).toEqual(expect.arrayContaining(["message_session"]));

      const reply = await tools.message_session.handler({
        session_id: "ws-w",
        message: "please rebase",
      });
      expect(reply.content[0].text).toBe('Sent to "worker".');
      await until(() => launches.length === 2, "worker query");
      expect(launches[1].cwd).toBe(root);
      expect(launches[1].panel?.tools.map((t) => t.name)).toEqual([
        "report_progress",
        "finish_task",
        "current_task",
        "list_objectives",
        "write_objective",
        "add_items",
        "update_item",
        "list_issues",
        "read_issue",
        "write_issues",
        "write_issue_group",
        "close_issues",
        "project_status",
        "read_session",
        "search_history",
        "read_entry",
        "query_history",
        "send_file",
        "list_device_dir",
        "fetch_device_file",
        "set_working_dir",
      ]);
      await until(
        () => frames.some((f) => f.type === "new_message" && f.workspaceId === "ws-w"),
        "delivered frame",
      );
      expect(frames).toContainEqual({ type: "workspace_unarchived", workspaceId: "ws-w" });
      const delivered = frames.find((f) => f.type === "new_message" && f.workspaceId === "ws-w")!
        .message as Message;
      expect(delivered).toMatchObject({
        content: "please rebase",
        status: "done",
        from: { workspaceId: "ws-lead", role: "lead" },
      });
    } finally {
      stop();
      log.mockRestore();
    }
    const saved = readState(base, "ws-w");
    expect(saved.archivedAt).toBeNull();
    expect(saved.messages!.map((m) => m.id).slice(0, 2)).toEqual(["h1", "h2"]);
    expect(saved.messages!.some((m) => m.from?.role === "lead")).toBe(true);
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("shows a worker waiting for the user to a client that connects, and once restored", async () => {
    const { base, web } = seed();
    const waiting = (agentId: string): Message[] => [
      {
        id: `${agentId}-t`,
        kind: "user",
        agentId: null,
        content: "do it",
        timestamp: 1000,
        status: "done",
        from: { workspaceId: "ws-lead", name: "lead", role: "lead" },
      },
      {
        id: `${agentId}-r`,
        kind: "agent",
        agentId,
        content: "Which branch?",
        timestamp: 1001,
        status: "done",
      },
    ];
    historyOf(base).save("ws-live", waiting("a-live"), "all");
    historyOf(base).save("ws-w", waiting("a-w"), "all");
    closeHistory(base);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop, port } = await start(base, web);
    try {
      const infos = frames.find((f) => f.type === "init")!.workspaces as Array<{
        id: string;
        awaitsUser?: boolean;
      }>;
      expect(infos.find((w) => w.id === "ws-live")!.awaitsUser).toBe(true);
      expect(infos.find((w) => w.id === "ws-w")!.awaitsUser).toBeUndefined();
      expect(infos.find((w) => w.id === "ws-lead")!.awaitsUser).toBeUndefined();

      // The user writes to it: what a client that connects now gets, the
      // first is told too.
      send({ type: "send_message", workspaceId: "ws-live", content: "main" });
      await until(() => launches.length === 1, "the turn");
      const other = new WebSocket(`ws://127.0.0.1:${port}/`);
      const got: Array<Record<string, unknown>> = [];
      other.on("message", (raw: Buffer) => got.push(JSON.parse(raw.toString()) as never));
      await until(() => got.some((f) => f.type === "init"), "the second client's list");
      other.close();
      const live = (got.find((f) => f.type === "init")!.workspaces as typeof infos).find(
        (w) => w.id === "ws-live",
      )!;
      expect(live.awaitsUser).toBeUndefined();
      const told = () => {
        const updates = frames
          .filter((f) => f.type === "workspace_updated")
          .map((f) => f.workspace as { id: string; awaitsUser?: boolean })
          .filter((w) => w.id === "ws-live");
        return updates.length > 0 && updates[updates.length - 1].awaitsUser === undefined;
      };
      await until(told, "the first client told it no longer waits");

      send({ type: "unarchive_workspace", workspaceId: "ws-w" });
      const updated = () =>
        frames
          .filter((f) => f.type === "workspace_updated")
          .map((f) => f.workspace as { id: string; awaitsUser?: boolean })
          .filter((w) => w.id === "ws-w");
      await until(() => updated().length > 0, "the restored worker's update");
      expect(updated()[0].awaitsUser).toBe(true);
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("has the projects check a worker whose turn ended or who went idle", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const idle = vi.spyOn(ProjectManager.prototype, "workerIdle");
    const { send, stop } = await start(base, web);
    try {
      send({ type: "abort", workspaceId: "ws-live" });
      await until(() => idle.mock.calls.length > 0, "the check");
      expect(idle.mock.calls[0][0].id).toBe("ws-live");
    } finally {
      stop();
      idle.mockRestore();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("saves a worker's turn a shutdown cut off as cut by the restart, and what drove it", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { send, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-lead", content: "hello" });
      await until(() => launches.length === 1, "lead query");
      const tools = Object.fromEntries(launches[0].panel!.tools.map((t) => [t.name, t]));
      await tools.message_session.handler({ session_id: "ws-live", message: "build it" });
      await until(() => launches.length === 2, "worker query");
    } finally {
      stop();
      log.mockRestore();
    }
    const saved = readState(base, "ws-live");
    const asked = saved.messages!.find((m) => m.content === "build it")!;
    expect(saved.agents[0].delivered).toMatchObject({ id: asked.id, stopped: "restart" });
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("retries the turns a rate limit paused before the restart, one at a time", async () => {
    // Both wait for the same reset, still to come.
    const { base, web, root } = seed({ livePaused: 7000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stop } = await start(base, web);
    try {
      for (let i = 0; i < 1000 && launches.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(launches[0].cwd).toBe(root);
      // The other one waits for its own slot.
      await new Promise((r) => setTimeout(r, 2500));
      expect(launches).toHaveLength(1);
    } finally {
      stop();
      log.mockRestore();
    }
    expect(readState(base, "ws-live").agents[0].pausedUntil).toBeUndefined();
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);

  it("keeps independent backends' retry times when restoring the same reset", async () => {
    const { base, web } = seed({ livePaused: 3600_000, liveCodex: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const slots = vi.spyOn(ProjectManager.prototype, "takeStartSlot");
    const { stop } = await start(base, web);
    try {
      expect(slots.mock.calls).toHaveLength(2);
      for (const [index, [earliest]] of slots.mock.calls.entries()) {
        expect(slots).toHaveNthReturnedWith(index + 1, earliest);
      }
    } finally {
      stop();
      slots.mockRestore();
      log.mockRestore();
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("retries a turn whose limit has reset without waiting behind another's retry hours away", async () => {
    const { base, web } = seed({ livePaused: 3600_000, orphanPaused: -1000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stop } = await start(base, web);
    try {
      await until(() => launches.length === 1, "the due retry");
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("starts a queued message and a due retry one slot apart", async () => {
    const { base, web } = seed({ liveQueued: true, orphanPaused: -1000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stop } = await start(base, web);
    try {
      await until(() => launches.length === 1, "the first start");
      await new Promise((r) => setTimeout(r, 2500));
      expect(launches).toHaveLength(1);
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("runs no retry for a worker archived while it waited for it", async () => {
    const { base, web } = seed({ livePaused: 3000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { send, stop } = await start(base, web);
    try {
      send({ type: "archive_workspace", workspaceId: "ws-live" });
      send({ type: "archive_workspace", workspaceId: "ws-orphan" });
      await new Promise((r) => setTimeout(r, 3300));
      expect(launches).toEqual([]);
    } finally {
      stop();
      log.mockRestore();
    }
    expect(readState(base, "ws-live").agents[0].pausedUntil).toBeUndefined();
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  }, 10_000);

  it("archives a lead only with its project, which a session opened again brings back", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    const archived = () =>
      frames.filter((f) => f.type === "workspace_archived").map((f) => f.workspaceId);
    const project = () =>
      frames.filter((f) => f.type === "project_updated").at(-1)?.project as
        { archivedAt?: number | null } | undefined;
    try {
      send({ type: "archive_workspace", workspaceId: "ws-lead" });
      await until(() => frames.some((f) => f.type === "error"), "the refusal");
      expect(frames.find((f) => f.type === "error")!.message).toBe(
        "A lead goes with its project: archive the project",
      );
      expect(archived()).toEqual([]);

      send({ type: "archive_project", projectId: "proj-1", archived: true });
      await until(
        () => archived().length === 2 && project() !== undefined,
        "project and sessions archived",
      );
      expect(archived().sort()).toEqual(["ws-lead", "ws-live"]);
      expect(project()?.archivedAt).toBeGreaterThan(0);

      send({ type: "unarchive_workspace", workspaceId: "ws-w" });
      const unarchived = () =>
        frames.filter((f) => f.type === "workspace_unarchived").map((f) => f.workspaceId);
      await until(
        () => project()?.archivedAt === null && unarchived().length === 2,
        "project and sessions restored",
      );
      expect(unarchived().sort()).toEqual(["ws-lead", "ws-w"]);
    } finally {
      stop();
      log.mockRestore();
    }
    expect(readState(base, "ws-lead").archivedAt).toBeNull();
    expect(readState(base, "ws-live").archivedAt).toBeGreaterThan(0);
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("archives at startup the sessions an archived project still had live", async () => {
    const { base, web } = seed();
    const file = path.join(base, ".agent-team", "projects", "proj-1", "project.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...saved, archivedAt: 5 }));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stop } = await start(base, web);
    stop();
    log.mockRestore();
    for (const id of ["ws-lead", "ws-live"]) {
      expect(readState(base, id).archivedAt).toBeGreaterThan(0);
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("runs a new lead and the workers it starts on Opus 5.5 at xhigh unless asked otherwise", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    try {
      const root = path.join(base, "other");
      fs.mkdirSync(root);
      send({ type: "create_project", name: "other", path: root });
      const created = () =>
        frames.find(
          (f) => f.type === "workspace_created" && (f.workspace as { cwd: string }).cwd === root,
        );
      await until(() => created() !== undefined, "the new lead");
      const leadId = (created()!.workspace as { id: string }).id;
      send({ type: "send_message", workspaceId: leadId, content: "hello" });
      await until(() => launches.length === 1, "lead query");
      expect(launches[0]).toMatchObject({ model: "claude-opus-5-5", effort: "xhigh" });

      const start_session = launches[0].panel!.tools.find((t) => t.name === "start_session")!;
      await start_session.handler({ title: "w", cwd: ".", task: "t" });
      await until(() => launches.length === 2, "worker query");
      expect(launches[1]).toMatchObject({ model: "claude-opus-5-5", effort: "xhigh" });
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("purges archived workers but never an archived lead, and the board forgets them", async () => {
    const { base, web } = seed({ leadArchived: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    try {
      send({ type: "purge_archived" });
      await until(
        () => frames.some((f) => f.type === "workspace_deleted" && f.workspaceId === "ws-w"),
        "worker purge",
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(frames.filter((f) => f.type === "workspace_deleted")).toEqual([
        { type: "workspace_deleted", workspaceId: "ws-w" },
      ]);
      expect(frames.some((f) => f.type === "project_deleted")).toBe(false);
      const updated = frames.filter((f) => f.type === "project_updated").pop()!;
      expect((updated.project as { objectives: Objective[] }).objectives[0].sessions).toEqual([
        "ws-live",
      ]);

      // Deleting the project unlinks its live worker; that survives a restart.
      send({ type: "delete_project", projectId: "proj-1" });
      await until(() => frames.some((f) => f.type === "project_deleted"), "project delete");
      expect(frames).toContainEqual({ type: "workspace_deleted", workspaceId: "ws-lead" });
    } finally {
      stop();
    }
    const again = await start(base, web);
    try {
      const init = again.frames.find((f) => f.type === "init")!;
      const infos = init.workspaces as Array<{
        id: string;
        cwd: string;
        projectLink?: { projectId: string; role: string };
      }>;
      expect(fs.existsSync(path.join(base, ".agent-team", "projects", "proj-1"))).toBe(false);
      // Every workspace belongs to its folder's project: the deleted project's
      // live worker joins a new one, with a fresh lead and no memory.
      const live = infos.find((w) => w.id === "ws-live")!;
      const projects = init.projects as Array<Project & { objectives: unknown[] }>;
      expect(projects).toHaveLength(1);
      expect(projects[0]).toMatchObject({ root: live.cwd, objectives: [] });
      expect(projects[0].archivedAt ?? null).toBeNull();
      expect(live.projectLink).toEqual({
        projectId: projects[0].id,
        role: "worker",
        unreported: true,
      });
      expect(infos.map((w) => w.id)).toContain(projects[0].leadWorkspaceId);
    } finally {
      again.stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });
});

describe("rate limits on the server", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const limit = (rateLimitType: string) => ({
    type: "rate_limit_event",
    rate_limit_info: { status: "rejected", rateLimitType },
    session_id: "s",
  });
  const result = (text: string) => ({
    type: "result",
    subtype: "success",
    result: text,
    session_id: "s",
  });
  // The API-error message the CLI ends each refused turn with (snap
  // fixture claude/usage-limit).
  const refused = {
    type: "assistant",
    message: { content: [{ type: "text", text: "You've hit your session limit · resets 1:50am" }] },
    parent_tool_use_id: null,
    error: "rate_limit",
    session_id: "s",
  };
  const paused = (frames: Array<Record<string, unknown>>) =>
    frames
      .filter((f) => f.type === "new_message")
      .map((f) => (f.message as Message).content)
      .filter((c) => c.includes("hit the 5-hour limit"));

  it("lets the retry the user's message started run through a weekly-limit failover", async () => {
    const { base, web } = seed();
    fs.writeFileSync(path.join(base, "config.toml"), '[accounts.other]\noauth_token = "t"\n');
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { send, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      await until(() => launches[0]?.prompts.length === 1, "the turn");
      launches[0].emit(limit("seven_day"));
      launches[0].emit(refused);
      launches[0].emit({ ...result("limit"), is_error: true });
      await wait(100);
      send({ type: "send_message", workspaceId: "ws-live", content: "U" });
      await wait(1500);
      expect(launches.map((l) => l.prompts)).toEqual([["P"], ["P"]]);
      launches[1].emit(result("done"));
      await until(() => launches[1].prompts.length === 2, "the user's message");
      expect(launches[1].prompts).toEqual(["P", "U"]);
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("waits a Codex weekly limit out to its reset, switching no Claude account", async () => {
    const { base, web } = seed({ liveCodex: true });
    fs.writeFileSync(path.join(base, "config.toml"), '[accounts.other]\noauth_token = "t"\n');
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400;
    // An app-server whose every turn the weekly limit refuses
    // (codex/usage-limit, with the long window spent).
    CodexSession.hooks = {
      transport: () => {
        const listeners: Array<(m: RpcMessage) => void> = [];
        const emit = (m: RpcMessage) => setImmediate(() => listeners.forEach((cb) => cb(m)));
        const params = { threadId: "thr_1" };
        return {
          write: (m) => {
            if (m.id == null || !m.method) return;
            if (m.method === "thread/start")
              emit({ id: m.id, result: { thread: { id: "thr_1" } } });
            else if (m.method !== "turn/start") emit({ id: m.id, result: {} });
            else {
              const turn = { id: "turn_1", status: "inProgress", error: null };
              emit({ id: m.id, result: { turn } });
              emit({ method: "turn/started", params: { ...params, turn } });
              emit({
                method: "account/rateLimits/updated",
                params: {
                  rateLimits: {
                    limitId: "codex",
                    primary: {
                      usedPercent: 30,
                      windowDurationMins: 300,
                      resetsAt: resetsAt - 86400,
                    },
                    secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt },
                    planType: null,
                  },
                },
              });
              const error = {
                message: "You've hit your usage limit.",
                codexErrorInfo: "usageLimitExceeded",
                additionalDetails: null,
              };
              emit({
                method: "turn/completed",
                params: { ...params, turn: { ...turn, status: "failed", error } },
              });
            }
          },
          onMessage: (cb) => listeners.push(cb),
          onClose: () => {},
          close: () => {},
        };
      },
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { server, frames, send, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      const posted = () =>
        frames.filter((f) => f.type === "new_message").map((f) => (f.message as Message).content);
      await until(() => posted().some((c) => c.includes("weekly limit")), "the pause");
      expect(posted().filter((c) => c.includes("limit"))).toEqual([
        expect.stringMatching(/hit the weekly limit — auto-retrying at /) as string,
      ]);
      expect(frames.some((f) => f.type === "default_account")).toBe(false);
      const entry = (
        server as unknown as {
          workspaces: Map<string, { agents: Map<string, { pausedUntil?: number }> }>;
        }
      ).workspaces
        .get("ws-live")!
        .agents.get("a-live")!;
      expect(entry.pausedUntil).toBe(resetsAt * 1000 + 60_000);
    } finally {
      CodexSession.hooks = null;
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("tells the agent to carry on after a limit on a turn the CLI started itself", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      await until(() => launches[0]?.prompts.length === 1, "the turn");
      const q = launches[0];
      q.emit(result("done"));
      q.emit(limit("five_hour"));
      q.emit(refused);
      q.emit({ ...result("limit"), is_error: true });
      await until(() => paused(frames).length > 0, "the pause");
      expect(paused(frames)[0]).toContain("it will be told to carry on at");
    } finally {
      stop();
      log.mockRestore();
    }
    const saved = readState(base, "ws-live").agents[0];
    expect(saved.pausedUntil).toBeDefined();
    expect(saved.lastPrompt).toBeUndefined();
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("reports a wake-up the limit refuses while the retry waits, and keeps that retry", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      await until(() => launches[0]?.prompts.length === 1, "the turn");
      const q = launches[0];
      q.emit({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt },
        session_id: "s",
      });
      q.emit(refused);
      q.emit({ ...result("limit"), is_error: true });
      await until(() => paused(frames).length > 0, "the pause");
      // A wake-up: the CLI sends no rate_limit_event again, only the refusal.
      // The retry it waits for stands, start slot and all.
      const slots = vi.spyOn(ProjectManager.prototype, "takeStartSlot");
      q.emit(refused);
      q.emit({ ...result("limit"), is_error: true });
      await wait(100);
      expect(paused(frames)).toHaveLength(1);
      expect(slots).not.toHaveBeenCalled();
      slots.mockRestore();
    } finally {
      stop();
      log.mockRestore();
    }
    const saved = readState(base, "ws-live");
    const replies = saved.messages!.filter((m) => m.kind === "agent");
    expect(replies.map((m) => m.status)).toEqual(["error", "error"]);
    expect(replies[1].events?.find((e) => e.kind === "error")?.content).toContain(
      "Usage limit reached (five-hour)",
    );
    expect(saved.agents[0]).toMatchObject({
      pausedUntil: resetsAt * 1000 + 60_000,
      lastPrompt: "P",
    });
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("pauses for no 429 while no usage limit stands", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { frames, send, stop } = await start(base, web);
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      await until(() => launches[0]?.prompts.length === 1, "the turn");
      const busy = "API Error: Server is temporarily limiting requests (not your usage limit)";
      launches[0].emit({ ...refused, message: { content: [{ type: "text", text: busy }] } });
      launches[0].emit({ ...result(busy), is_error: true });
      await wait(100);
      expect(paused(frames)).toEqual([]);
    } finally {
      stop();
      log.mockRestore();
    }
    const saved = readState(base, "ws-live");
    expect(saved.agents[0].pausedUntil).toBeUndefined();
    const reply = saved.messages!.find((m) => m.kind === "agent");
    expect(reply?.events?.find((e) => e.kind === "error")?.content).toContain(
      "not your usage limit",
    );
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("waits half an hour, not a minute, when a refusal names a reset already past", async () => {
    const { base, web } = seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { send, stop } = await start(base, web);
    const before = Date.now();
    try {
      send({ type: "send_message", workspaceId: "ws-live", content: "P" });
      await until(() => launches[0]?.prompts.length === 1, "the turn");
      launches[0].emit({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "five_hour",
          resetsAt: Math.floor(before / 1000) - 600,
        },
        session_id: "s",
      });
      launches[0].emit(refused);
      launches[0].emit({ ...result("limit"), is_error: true });
      await wait(100);
    } finally {
      stop();
      log.mockRestore();
    }
    const retryAt = readState(base, "ws-live").agents[0].pausedUntil!;
    expect(retryAt - before).toBeGreaterThanOrEqual(30 * 60_000);
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it("saves the workspace once its retry has gone", async () => {
    const { base, web } = seed({ livePaused: -1000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stop } = await start(base, web);
    try {
      await until(() => launches.length === 1, "the retry");
      await until(
        () => readState(base, "ws-live").agents[0].pausedUntil === undefined,
        "the saved state",
      );
    } finally {
      stop();
      log.mockRestore();
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 });
  });
});
