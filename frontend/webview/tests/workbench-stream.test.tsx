import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThemeProps } from "../src/appearance";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import { NavigationContext, useNavigation } from "../src/core/navigation";
import {
  useServer,
  type AgentInfo,
  type HostInfo,
  type Message,
  type ModelOption,
  type Project,
  type StreamEvent,
  type Workspace,
} from "../src/state/useServer";
import { Composer } from "../src/themes/workbench/Composer";
import { StageHeader } from "../src/themes/workbench/StageHeader";
import { StreamView } from "../src/themes/workbench/StreamView";
import styles from "../src/themes/workbench/stream.css?raw";
import { useEditorTabs } from "../src/themes/workbench/useEditorTabs";
import { mockOutbox, picture } from "./ack-store";
import { FakeSocket } from "./fakeSocket";

const architect: AgentInfo = {
  id: "architect",
  name: "Architect",
  model: "agy/gemini-4-neon",
  avatar: "avatars/Alice.jpg",
  color: "#8ab4f8",
  isDefault: true,
  effort: "high",
  effortLevels: ["low", "high"],
  context: { tokens: 100_000, window: 1_000_000 },
};
const builder: AgentInfo = {
  ...architect,
  id: "builder",
  name: "Builder",
  isDefault: false,
};
const models: ModelOption[] = [
  { id: architect.model, label: "Gemini 4 Neon", backend: "agy", effortLevels: ["low", "high"] },
  {
    id: "agy/gemini-4-carbon",
    label: "Gemini 4 Carbon",
    backend: "agy",
    effortLevels: ["low", "high"],
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    backend: "claude",
    effortLevels: ["low", "high"],
  },
];
const device: HostInfo = {
  id: "local",
  label: "Station",
  type: "local",
  connected: true,
  accounts: ["team"],
};
const project: Project = {
  id: "proj-test",
  name: "Project Test",
  root: "D:/repo",
  leadWorkspaceId: "ws-origin",
  createdAt: 1,
  objectives: [],
};

const user = (id: string, content: string, options: Partial<Message> = {}): Message => ({
  id,
  kind: "user",
  agentId: null,
  timestamp: 100,
  status: "done",
  content,
  ...options,
});
const answer = (id: string, content: string, options: Partial<Message> = {}): Message => ({
  id,
  kind: "agent",
  agentId: architect.id,
  timestamp: 101,
  status: "done",
  content,
  ...options,
});
const workspace = (options: Partial<Workspace> = {}): Workspace => ({
  id: "ws-main",
  name: "Long session name",
  hostId: "local",
  project: "repo",
  cwd: "D:/repo",
  agents: [architect],
  messages: [],
  messagesLoaded: true,
  createdAt: 1,
  ...options,
});

function StageProbe() {
  const server = useServer();
  const { nav, route } = useNavigation("ws-main");
  const { controllers, drafts } = useWorkspaceControllers(server, nav, true, false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const props: ThemeProps = { nav, server, controllers, drafts, openSettings: () => undefined };
  const tabs = useEditorTabs(props);
  return (
    <NavigationContext.Provider value={nav}>
      <main className="wb-root">
        <StageHeader
          {...props}
          tabs={tabs}
          tasksOpen={tasksOpen}
          onToggleTasks={() => setTasksOpen((open) => !open)}
        />
        {!route.board && (
          <>
            <StreamView {...props} />
            <Composer {...props} />
          </>
        )}
        <output aria-label="Search permission">
          {controllers.inspector.searchPromptOpen ? "requested" : "closed"}
        </output>
        <output aria-label="File target">{controllers.inspector.files?.ref.path}</output>
        <button
          type="button"
          onClick={() =>
            controllers.composer.askAbout({
              path: "D:/repo/src/read.ts",
              from: 7,
              to: 8,
              text: "const value = 2;",
              lang: "ts",
            })
          }
        >
          Ask about lines
        </button>
      </main>
    </NavigationContext.Provider>
  );
}

async function boot(
  workspaces: Workspace[],
  options: { projects?: Project[]; sendAck?: boolean } = {},
) {
  history.replaceState(null, "", "#/workspace/ws-main");
  render(<StageProbe />);
  const socket = FakeSocket.instances.at(-1)!;
  await act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces,
      projects: options.projects,
      hosts: [device],
      config: {
        presets: [{ name: "Reviewer", avatar: "glyph:hex", color: "#9aa0a6" }],
        models,
        commands: [
          { name: "clear", description: "Clear context", argumentHint: "" },
          { name: "compact", description: "Compact context", argumentHint: "" },
        ],
        capabilities: { sendAck: options.sendAck ?? false },
      },
    });
    return Promise.resolve();
  });
  return {
    receive: (frame: unknown) => act(() => socket.receive(frame)),
    frames: (type: string) => socket.frames().filter((frame) => frame.type === type),
  };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name),
  });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  mockOutbox();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps streamed thoughts, notices and interleaved prose in transcript order", async () => {
  const { receive } = await boot([
    workspace({
      messages: [
        user("prompt", "Inspect the file"),
        answer("reply", "Before tools.", { status: "streaming" }),
      ],
    }),
  ]);
  const stream = (event: StreamEvent) =>
    receive({ type: "stream_event", workspaceId: "ws-main", messageId: "reply", event });
  stream({ kind: "thinking_delta", content: "Reading the request" });
  expect(await screen.findByText("Reading the request")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Thinking/ }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  const afterIntro = "Before tools.".length;
  stream({
    kind: "thinking",
    content: "Reading the request",
    durationMs: 3400,
    contentOffset: afterIntro,
  });
  stream({
    kind: "notice",
    level: "info",
    content: "**Plan**\n- [x] Read the file",
    contentOffset: afterIntro,
  });
  stream({ kind: "text_delta", content: "After tools." });
  const thought = await screen.findByRole("button", { name: "Thought for 3.4s" });
  expect(thought.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(thought);
  const prose = screen.getByText("Before tools.");
  const plan = screen.getByText("Read the file");
  const continuation = await screen.findByText("After tools.");
  expect(prose.compareDocumentPosition(thought) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(thought.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    plan.compareDocumentPosition(continuation) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  expect(prose.closest("article")?.parentElement?.hasAttribute("data-transcript-list")).toBe(true);
});

it("folds tool runs, lazy-loads results and subagent transcripts, and opens a step's exact file line", async () => {
  const events: StreamEvent[] = [
    {
      kind: "tool_use",
      toolName: "Read",
      toolUseId: "read",
      content: "**Read** `src/read.ts:14`",
      resultLength: 17,
      durationMs: 42,
    },
    {
      kind: "tool_use",
      toolName: "Edit",
      toolUseId: "edit",
      content: "**Edit** `src/read.ts`",
      bodyLength: 80,
      durationMs: 80,
    },
    {
      kind: "subagent_start",
      toolUseId: "agent-call",
      content: "",
      subagent: {
        taskId: "task-one",
        description: "Trace imports",
        taskType: "local_agent",
        status: "running",
        eventCount: 1,
      },
    },
  ];
  const { frames, receive } = await boot([
    workspace({ messages: [answer("reply", "Complete", { detail: "summary", events })] }),
  ]);
  const group = screen.getByRole("button", { name: "2 steps" });
  fireEvent.click(group);
  expect(screen.queryByRole("button", { name: /^Read details/ })).toBeNull();
  fireEvent.click(group);
  fireEvent.click(screen.getByRole("button", { name: "src/read.ts:14" }));
  expect(location.hash).toBe("#/workspace/ws-main/files/src/read.ts?line=14");
  fireEvent.click(screen.getByRole("button", { name: /^Read details/ }));
  expect(frames("load_message_details")).toEqual([
    { type: "load_message_details", workspaceId: "ws-main", messageId: "reply" },
  ]);
  receive({
    type: "message_details",
    workspaceId: "ws-main",
    messageId: "reply",
    events: [
      { ...events[0], resultLength: undefined, toolResult: "export const x = 1;" },
      {
        ...events[1],
        bodyLength: undefined,
        content: "**Edit** `src/read.ts`\n```diff\n- old line\n+ new line\n```",
        toolResult: "applied",
      },
      events[2],
    ],
  });
  expect(screen.getByText("export const x = 1;")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Edit details/ }));
  expect(screen.getByText("+ new line").className).toBe("hljs-addition");
  fireEvent.click(screen.getByRole("button", { name: /Subagent · Trace imports/ }));
  expect(frames("load_subagent_events")).toMatchObject([
    { workspaceId: "ws-main", messageId: "reply", taskId: "task-one" },
  ]);
  receive({
    type: "subagent_events",
    workspaceId: "ws-main",
    messageId: "reply",
    taskId: "task-one",
    events: [
      {
        kind: "tool_use",
        toolName: "Bash",
        content: "**Bash**\n```bash\ncat src/read.ts\n```",
        toolResult: "done",
      },
    ],
  });
  expect(screen.getByRole("button", { name: /Run details · cat src\/read.ts/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel subagent" }));
  expect(frames("cancel_subagent")).toMatchObject([
    { workspaceId: "ws-main", agentId: architect.id, taskId: "task-one" },
  ]);
});

it("routes delivered file references and session links to the sender and keeps My messages searchable", async () => {
  const origin = workspace({
    id: "ws-origin",
    name: "Origin session",
    messages: [user("original", "Original request")],
  });
  const { frames } = await boot([
    workspace({
      messages: [
        user("sent", "My searchable prompt"),
        user("incoming", "Review `src/from.ts:8`", {
          from: { workspaceId: origin.id, name: origin.name, role: "worker" },
          images: [{ name: "result.png", url: "/uploads/result.png" }],
        }),
        answer("report", "", {
          events: [
            {
              kind: "tool_use",
              toolName: "mcp__panel__message_session",
              content: "**message_session** `ws-origin`\n\n> A note",
              toolResult: 'Sent to "Origin session".',
            },
          ],
        }),
      ],
    }),
    origin,
  ]);
  expect(screen.getByRole("img", { name: "result.png" }).closest("a")?.getAttribute("href")).toBe(
    "/uploads/result.png",
  );
  fireEvent.click(screen.getByRole("button", { name: "src/from.ts:8" }));
  expect(location.hash).toBe("#/workspace/ws-main/files/src/from.ts?owner=ws-origin&line=8");
  expect(screen.getByLabelText("File target").textContent).toBe("src/from.ts");
  fireEvent.click(screen.getByRole("button", { name: "My messages" }));
  const sent = screen.getByRole("region", { name: "My messages" });
  fireEvent.click(within(sent).getByRole("button", { name: "Search my messages" }));
  fireEvent.change(within(sent).getByRole("searchbox"), { target: { value: "searchable" } });
  fireEvent.click(within(sent).getByRole("button", { name: /My searchable prompt/ }));
  await waitFor(() =>
    expect(document.querySelector("#msg-sent")?.classList.contains("wb-turn-highlight")).toBe(true),
  );
  await waitFor(() =>
    expect(location.hash).toBe("#/workspace/ws-main/files/src/from.ts?owner=ws-origin&line=8"),
  );
  fireEvent.click(screen.getByRole("button", { name: "From Origin session" }));
  expect(location.hash).toMatch(/^#\/workspace\/ws-origin(?:\/|$)/);
  expect(frames("load_messages").at(-1)).toMatchObject({ workspaceId: origin.id });
  expect(screen.getByText("Original request")).toBeTruthy();
});

it("uses controller completion, preserves IME and drafts until ACK, and sends a quote alongside a line excerpt", async () => {
  const { frames, receive } = await boot(
    [workspace({ agents: [architect, builder], messages: [answer("reply", "A prior answer")] })],
    { sendAck: true },
  );
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(input, { target: { value: "/c" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("/compact ");
  expect(frames("send_message")).toHaveLength(0);
  fireEvent.change(input, { target: { value: "@Bu" } });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input.value).toBe("@Builder ");
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "@Builder 检查一下" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(frames("send_message")).toHaveLength(0);
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(frames("send_message")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Ask about lines" }));
  fireEvent.click(screen.getByRole("button", { name: "Quote this message" }));
  expect(screen.getByText(/Replying to/).textContent).toContain("A prior answer");
  expect(input.value).toBe(
    "@Builder 检查一下\n\n`src/read.ts:7-8`\n```ts\nconst value = 2;\n```\n",
  );
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(frames("send_message")).toHaveLength(1));
  const sent = frames("send_message")[0];
  expect(sent).toMatchObject({
    workspaceId: "ws-main",
    content: input.value.trim(),
    quote: { messageId: "reply", agentId: architect.id, content: "A prior answer" },
  });
  expect(input.value).toContain("检查一下");
  await act(() => {
    receive({ type: "send_ack", workspaceId: "ws-main", clientId: sent.clientId, ok: true });
    return Promise.resolve();
  });
  expect(input.value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove quote" })).toBeNull();
});

it("attaches pasted images and preserves queue, per-agent stop and stop-all actions", async () => {
  const { frames } = await boot([
    workspace({
      agents: [
        { ...architect, busy: true },
        { ...builder, busy: true },
      ],
      messages: [
        user("queued", "queued message", { status: "queued" }),
        user("steering", "steered message", { status: "queued", steering: true }),
      ],
    }),
  ]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const shot = picture("shot.png", "image");
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shot");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  fireEvent.paste(input, {
    clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => shot }] },
  });
  expect(createObjectURL).toHaveBeenCalledWith(shot);
  expect(screen.getByRole("img", { name: "shot.png" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
  expect(screen.queryByRole("img", { name: "shot.png" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove from queue" }));
  expect(frames("cancel_queued")).toMatchObject([{ workspaceId: "ws-main", messageId: "queued" }]);
  expect(screen.getByText("Steering")).toBeTruthy();
  fireEvent.change(input, { target: { value: "next turn" } });
  fireEvent.click(screen.getByRole("button", { name: "Queue" }));
  await waitFor(() =>
    expect(frames("send_message")).toMatchObject([
      { workspaceId: "ws-main", content: "next turn", delivery: "queue" },
    ]),
  );
  fireEvent.change(input, { target: { value: "steer right now" } });
  fireEvent.click(screen.getByRole("button", { name: "Steer" }));
  await waitFor(() =>
    expect(frames("send_message")).toMatchObject([
      { workspaceId: "ws-main", content: "next turn", delivery: "queue" },
      { workspaceId: "ws-main", content: "steer right now" },
    ]),
  );
  expect(frames("send_message")[1].delivery).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Stop Architect" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop all" }));
  expect(frames("interrupt")).toEqual([
    { type: "interrupt", workspaceId: "ws-main", agentId: architect.id },
    { type: "interrupt", workspaceId: "ws-main" },
  ]);
});

it("completes a mention at the caret and clamps command selection after choices disappear", async () => {
  const { receive, frames } = await boot([workspace({ agents: [architect, builder] })]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(input, {
    target: { value: "Ask @Bui about tests", selectionStart: 8, selectionEnd: 8 },
  });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input.value).toBe("Ask @Builder about tests");
  fireEvent.change(input, { target: { value: "/c" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  receive({
    type: "commands_update",
    commands: [{ name: "clear", description: "", argumentHint: "" }],
  });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("/clear ");
  expect(frames("send_message")).toHaveLength(0);
});

it("shows only plugin slash completions when the active plugin hides agent commands", async () => {
  const { receive } = await boot([workspace({ agents: [architect] })]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const plugin = {
    id: "operations",
    version: "1",
    commands: [{ id: "status", silentToAgent: true }],
    views: [],
    probes: [],
  };
  const show = (details?: typeof plugin & { hideAgentCommands?: boolean }) =>
    receive({
      type: "plugin_state",
      workspaceId: "ws-main",
      summary: { plugin: details },
      approvals: [],
    });
  show(plugin);
  fireEvent.change(input, { target: { value: "/" } });
  expect(screen.getByRole("option", { name: /^\/status/ })).toBeTruthy();
  expect(screen.getByRole("option", { name: /^\/compact/ })).toBeTruthy();
  show({ ...plugin, hideAgentCommands: true });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["/status"]);
  show();
  expect(screen.queryByRole("option", { name: /^\/status/ })).toBeNull();
  expect(screen.getByRole("option", { name: /^\/clear/ })).toBeTruthy();
});

it("opens and switches Board, Agents and Tasks, and dispatches live member and project operations", async () => {
  const { frames } = await boot(
    [
      workspace({
        agents: [architect, builder],
        projectLink: { projectId: project.id, role: "worker" },
        git: { branch: "feat/a-long-word", dirty: 4, ahead: 2, behind: 0 },
        pr: {
          number: 184,
          url: "https://example.com/pull/184",
          title: "Workbench",
          state: "open",
          draft: false,
          checks: "success",
        },
        messages: [
          answer("one", "Architect message"),
          answer("two", "Builder message", { agentId: builder.id }),
        ],
      }),
    ],
    { projects: [project] },
  );
  const board = screen.getByRole("button", { name: "Show Board for Long session name" });
  fireEvent.click(board);
  expect(location.hash).toBe("#/project/proj-test/board");
  fireEvent.click(screen.getByRole("button", { name: "Session agents" }));
  expect(location.hash).toBe("#/workspace/ws-main/agents");
  const agents = screen.getByRole("dialog", { name: "Session agents" });
  fireEvent.click(within(agents).getByRole("button", { name: "Builder" }));
  expect(screen.getByText("Builder message")).toBeTruthy();
  expect(screen.queryByText("Architect message")).toBeNull();
  fireEvent.change(within(agents).getByRole("combobox", { name: "Builder's model" }), {
    target: { value: "agy/gemini-4-carbon" },
  });
  fireEvent.change(within(agents).getByRole("combobox", { name: "Builder's reasoning effort" }), {
    target: { value: "low" },
  });
  await waitFor(() =>
    expect(frames("send_message")).toMatchObject([
      { target: builder.id, content: "/model agy/gemini-4-carbon" },
      { target: builder.id, content: "/effort low" },
    ]),
  );
  fireEvent.click(within(agents).getByRole("button", { name: "Clear Builder's context" }));
  fireEvent.click(within(agents).getByRole("button", { name: "Remove Builder" }));
  expect(frames("clear_context")).toMatchObject([{ agentId: builder.id }]);
  expect(frames("remove_agent")).toMatchObject([{ agentId: builder.id }]);
  fireEvent.click(board);
  expect(screen.queryByRole("dialog", { name: "Session agents" })).toBeNull();
  expect(location.hash).toBe("#/project/proj-test/board");
  fireEvent.click(screen.getByRole("button", { name: "Show conversation for Long session name" }));
  fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
  expect(screen.getByRole("button", { name: "Tasks" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: /Git changes/ }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/ws-main/changes"));
  expect(screen.getByRole("button", { name: "Tasks" }).getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("link", { name: "Pull request #184" }).getAttribute("href")).toBe(
    "https://example.com/pull/184",
  );
  fireEvent.click(screen.getByRole("button", { name: "Report to lead" }));
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(frames("set_reporting")).toMatchObject([{ workspaceId: "ws-main", reports: false }]);
  expect(frames("archive_workspace")).toMatchObject([{ workspaceId: "ws-main" }]);
});

it("adds a selected agent and opens real search permission and in-place upgrade for a temporary conversation", async () => {
  const { frames, receive } = await boot([workspace()]);
  fireEvent.click(screen.getByRole("button", { name: "Session agents" }));
  fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
  const add = screen.getByRole("dialog", { name: "Add agent" });
  fireEvent.change(within(add).getByRole("textbox", { name: "Name (or use preset)" }), {
    target: { value: "Test Reviewer" },
  });
  fireEvent.click(within(add).getByRole("button", { name: "Model" }));
  fireEvent.click(within(add).getByRole("button", { name: /^Claude/ }));
  fireEvent.click(within(add).getByRole("option", { name: "Claude Sonnet 5" }));
  fireEvent.change(within(add).getByRole("combobox", { name: "Account" }), {
    target: { value: "team" },
  });
  fireEvent.change(within(add).getByRole("combobox", { name: "Reasoning effort" }), {
    target: { value: "high" },
  });
  fireEvent.click(within(add).getByRole("button", { name: "Add" }));
  expect(frames("add_agent")).toMatchObject([
    {
      workspaceId: "ws-main",
      name: "Test Reviewer",
      avatar: "glyph:hex",
      model: "claude-sonnet-5",
      account: "team",
      effort: "high",
    },
  ]);
  await waitFor(() => expect(location.hash).toBe("#/workspace/ws-main/agents"));
  fireEvent.click(screen.getByRole("button", { name: "Close agents" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/ws-main"));
  receive({ type: "workspace_updated", workspace: workspace({ task: true, cwd: "" }) });
  fireEvent.click(screen.getByRole("button", { name: "Allow file search" }));
  expect(screen.getByLabelText("Search permission").textContent).toBe("requested");
  expect(screen.getByRole("button", { name: "Attach image" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Upgrade to project" }));
  const upgrade = screen.getByRole("dialog", { name: "Upgrade to project" });
  fireEvent.change(within(upgrade).getByRole("textbox", { name: "Project name" }), {
    target: { value: "New project" },
  });
  fireEvent.click(within(upgrade).getByRole("button", { name: "Upgrade" }));
  expect(frames("promote_task")).toMatchObject([{ workspaceId: "ws-main", name: "New project" }]);
});

it("pins stream updates at the bottom and preserves position while reading an earlier turn and older pages", async () => {
  const { frames, receive } = await boot([
    workspace({
      hasMore: true,
      messages: [user("first", "First prompt"), answer("reply", "Start", { status: "streaming" })],
    }),
  ]);
  const panel = screen.getByRole("region", { name: "Conversation transcript" });
  let height = 420;
  let top = 220;
  Object.defineProperties(panel, {
    clientHeight: { get: () => 200 },
    scrollHeight: { get: () => height },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, height - 200));
      },
    },
  });
  fireEvent.scroll(panel);
  const stream = (content: string) =>
    receive({
      type: "stream_event",
      workspaceId: "ws-main",
      messageId: "reply",
      event: { kind: "text_delta", content },
    });
  height = 480;
  stream(" more");
  expect(await screen.findByText("Start more")).toBeTruthy();
  expect(top).toBe(280);
  panel.scrollTop = 40;
  fireEvent.scroll(panel);
  expect(frames("load_messages").at(-1)).toMatchObject({ before: 100, workspaceId: "ws-main" });
  height = 500;
  stream(" text");
  expect(await screen.findByText("Start more text")).toBeTruthy();
  expect(top).toBe(40);
  const previous = document.getElementById("msg-first")!;
  Object.defineProperty(previous, "offsetTop", { get: () => 140 });
  height = 640;
  receive({
    type: "workspace_messages",
    workspaceId: "ws-main",
    before: 100,
    hasMore: false,
    messages: [user("old", "Earlier prompt", { timestamp: 50 })],
  });
  expect(top).toBe(180);
  fireEvent.click(screen.getByRole("button", { name: /Turn 1 · Earlier prompt/ }));
  await waitFor(() =>
    expect(document.querySelector("#msg-old")?.classList.contains("wb-turn-highlight")).toBe(true),
  );
});

it("keeps visual rules scoped to Workbench and provides a compact stage layout", () => {
  const selectors = styles.match(/[^{}]+(?=\{)/g) ?? [];
  for (const entry of selectors) {
    const selector = entry.trim();
    if (selector.startsWith("@") || selector === "from" || selector === "to") continue;
    expect(selector).toMatch(/^\.wb-root\s/);
  }
  expect(styles).toContain("max-width: 780px");
  expect(styles).toContain("@container wb-stage-header (max-width: 410px)");
  expect(styles).toContain("@container (max-width: 500px)");
  expect(styles).toMatch(
    /\.wb-prose\s*\{[^}]*font-size: var\(--font-size, 14px\);[^}]*line-height: 1\.72;/,
  );
  expect(styles).toMatch(/\.wb-composer > textarea\s*\{[^}]*font-size: var\(--font-size, 14px\);/);
});
