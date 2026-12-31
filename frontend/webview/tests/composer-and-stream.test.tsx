import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioProps } from "../src/studio/types";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import { NavigationContext, useNavigation } from "../src/core/navigation";
import {
  useServer,
  type AgentInfo,
  type HostInfo,
  type Message,
  type ModelOption,
  type Project,
  type Workspace,
} from "../src/state/useServer";
import { Composer } from "../src/chat/Composer";
import { StreamView } from "../src/chat/StreamView";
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
  const props: StudioProps = { nav, server, controllers, drafts, openSettings: () => undefined };
  return (
    <NavigationContext.Provider value={nav}>
      <main className="yoke-root">
        {!route.board && (
          <>
            <StreamView {...props} />
            <Composer {...props} />
          </>
        )}
        <output aria-label="Search permission">
          {controllers.inspector.searchPromptOpen ? "requested" : "closed"}
        </output>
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

it("expands a single editor on focus and preserves a multiline draft and selection on blur", async () => {
  await boot([workspace()]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const form = input.form!;
  expect(form.dataset.expanded).toBe("false");
  act(() => input.focus());
  expect(form.dataset.expanded).toBe("true");
  expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("10");
  fireEvent.change(input, { target: { value: "one\ntwo" } });
  input.setSelectionRange(2, 5);
  act(() => input.blur());
  expect(form.dataset.expanded).toBe("true");
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(input);
  expect(input.value).toBe("one\ntwo");
  expect(input.selectionStart).toBe(2);
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(form.dataset.expanded).toBe("false");
});

it("uses the quick model menu to target an agent without adding an @ string to the draft", async () => {
  const { frames } = await boot([workspace({ agents: [architect, builder] })]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(input, { target: { value: "Please review" } });
  const target = screen.getByRole("button", { name: "Switch agent, model or reasoning effort" });
  fireEvent.click(target);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Architect's model" }).value).toBe(
    architect.model,
  );
  fireEvent.click(screen.getByRole("button", { name: /Builder Gemini 4 Neon/ }));
  expect(target.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Please review");
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(frames("send_message")).toMatchObject([
      { target: builder.id, content: "Please review" },
    ]),
  );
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
  expect(input.value).toBe("");
  expect(screen.getByRole("button", { name: "Remove recipient Builder" })).toBeTruthy();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "检查一下" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(frames("send_message")).toHaveLength(0);
  const composition = new CompositionEvent("compositionend", { bubbles: true });
  const confirm = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
  Object.defineProperty(confirm, "timeStamp", { value: composition.timeStamp });
  fireEvent(input, composition);
  fireEvent(input, confirm);
  expect(frames("send_message")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Ask about lines" }));
  fireEvent.click(screen.getByRole("button", { name: "Quote this message" }));
  expect(screen.getByText(/Replying to/).textContent).toContain("A prior answer");
  expect(input.value).toBe("检查一下\n\n`src/read.ts:7-8`\n```ts\nconst value = 2;\n```\n");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(frames("send_message")).toHaveLength(1));
  const sent = frames("send_message")[0];
  expect(sent).toMatchObject({
    workspaceId: "ws-main",
    content: input.value.trim(),
    target: builder.id,
    quote: { messageId: "reply", agentId: architect.id, content: "A prior answer" },
  });
  expect(input.value).toContain("检查一下");
  await act(() => {
    receive({ type: "send_ack", workspaceId: "ws-main", clientId: sent.clientId, ok: true });
    return Promise.resolve();
  });
  expect(input.value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove quote" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove recipient Builder" })).toBeNull();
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

it("preserves pasted @ text and never routes it to a matching agent", async () => {
  const { frames } = await boot([workspace({ agents: [architect, builder] })]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const content = "@Builder install @roamhq/wrtc";
  fireEvent.change(input, { target: { value: content } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(frames("send_message")).toHaveLength(1));
  expect(frames("send_message")[0].content).toBe(content);
  expect(frames("send_message")[0].target).toBeUndefined();
});

it("completes a mention at the caret and clamps command selection after choices disappear", async () => {
  const { receive, frames } = await boot([workspace({ agents: [architect, builder] })]);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(input, {
    target: { value: "Ask @Bui about tests", selectionStart: 8, selectionEnd: 8 },
  });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input.value).toBe("Ask about tests");
  fireEvent.click(screen.getByRole("button", { name: "Remove recipient Builder" }));
  expect(input.value).toBe("Ask about tests");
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
    expect(document.querySelector("#msg-old")?.classList.contains("yoke-turn-highlight")).toBe(
      true,
    ),
  );
});
