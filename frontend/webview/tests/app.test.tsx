import "./loadThemes";
import { mockOutbox, picture } from "./ack-store";
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from "vitest";
import { render, renderHook, act, fireEvent, screen, cleanup } from "@testing-library/react";
import { useDraftStorage } from "../src/state/drafts";
import { startAppearance, themes, updateAppearance } from "../src/appearance";
import { App } from "../src/App";
import css from "../src/styles.css?raw";
import bloomCss from "../src/themes/bloom/styles.css?raw";
import { AUTO_RELOAD, type AgentInfo, type Message } from "../src/state/useServer";

// The server end of the socket: the test opens it, feeds frames and reads
// what the app sent.
class FakeSocket {
  static instances: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(frame: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  drop() {
    this.readyState = FakeSocket.CLOSED;
    act(() => this.onclose?.());
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  }
}

const AGENT: AgentInfo = {
  id: "a1",
  name: "Alice",
  model: "claude-opus-5-5",
  avatar: "🤖",
  color: "#888",
  isDefault: true,
};

const settled = (i: number): Message => ({
  id: `s${i}`,
  kind: "agent",
  agentId: "a1",
  content: `done ${i}`,
  timestamp: 1000 + i,
  status: "done",
  events: [{ kind: "tool_use", content: `**Read** f${i}`, toolUseId: `t${i}`, contentOffset: 0 }],
});

const live: Message = {
  id: "live",
  kind: "agent",
  agentId: "a1",
  content: "",
  timestamp: 5000,
  status: "streaming",
  events: [],
};

function openSocket(
  sock: FakeSocket,
  agents: AgentInfo[],
  others: string[] = [],
  sendAck?: boolean,
) {
  const workspace = (id: string, name: string) => ({
    id,
    name,
    project: "p",
    hostId: "local",
    cwd: "/tmp",
    agents,
    messages: [],
    createdAt: 1,
  });
  act(() => sock.open());
  sock.receive({
    type: "init",
    workspaces: [workspace("w1", "w"), ...others.map((id) => workspace(id, id))],
    config: {
      presets: [],
      models: [],
      commands: [],
      hosts: {},
      capabilities: sendAck === undefined ? undefined : { sendAck },
    },
    hosts: [],
  });
}

const portableWorkspace = {
  id: "w1",
  name: "w",
  project: "p",
  hostId: "desktop",
  portable: true,
  cwd: "/repo",
  agents: [AGENT],
  messages: [],
  createdAt: 1,
};

const desktop = (connected: boolean) => ({
  id: "desktop",
  label: "Desktop",
  type: "remote",
  connected,
});

function openPortable(online: boolean) {
  const sock = FakeSocket.instances.at(-1)!;
  act(() => sock.open());
  sock.receive({
    type: "init",
    workspaces: [
      portableWorkspace,
      { ...portableWorkspace, id: "w2", name: "w2", portable: false },
    ],
    config: { presets: [], models: [], commands: [], hosts: {} },
    hosts: [desktop(online)],
  });
  return sock;
}

// App connected to workspace w1 with `messages` as its newest page.
function boot(
  messages: Message[],
  {
    agents = [AGENT],
    hasMore = false,
    others = [] as string[],
    sendAck = undefined as boolean | undefined,
  } = {},
) {
  render(<App />);
  const sock = FakeSocket.instances.at(-1)!;
  openSocket(sock, agents, others, sendAck);
  sock.receive({ type: "workspace_messages", workspaceId: "w1", messages, hasMore });
  frame();
  return sock;
}

const frame = () =>
  act(() => {
    vi.advanceTimersByTime(20);
  });

const delta = (content: string) => ({
  type: "stream_event",
  workspaceId: "w1",
  messageId: "live",
  event: { kind: "text_delta", content },
});

const scroller = () => document.querySelector(".messages") as HTMLElement;
const composer = () => document.querySelector("textarea")!;
const selectWorkspace = (name: string) =>
  fireEvent.click(
    [...document.querySelectorAll(".task-item")].find(
      (el) => el.querySelector(".task-name-text")!.firstChild!.textContent === name,
    )!,
  );

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

// jsdom has no layout: give the scroller fixed geometry.
function fakeGeometry(el: HTMLElement, geo: { top: number; height: number; client: number }) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => geo.height });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => geo.client });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => geo.top,
    set: (v: number) => (geo.top = v),
  });
}

let scrollIntoView: MockInstance<(arg?: boolean | ScrollIntoViewOptions) => void>;
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memory.set(k, v);
    },
    removeItem: (k: string) => {
      memory.delete(k);
    },
  });
  updateAppearance({ theme: "one-dark" });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  scrollIntoView = vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function attachImage(name: string) {
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["image"], name, { type: "image/png" })] },
  });
}

it("keeps text messaging available when the browser blocks IndexedDB access", async () => {
  const original = Object.getOwnPropertyDescriptor(window, "indexedDB");
  Object.defineProperty(window, "indexedDB", {
    configurable: true,
    get() {
      throw new DOMException("Storage blocked", "SecurityError");
    },
  });
  try {
    const sock = boot([]);
    await act(async () => {});
    fireEvent.change(composer(), { target: { value: "hello" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    expect(sock.frames().find((f) => f.type === "send_message")?.content).toBe("hello");
  } finally {
    if (original) Object.defineProperty(window, "indexedDB", original);
    else Reflect.deleteProperty(window, "indexedDB");
  }
});

it("waits for stored images before sending and merges attachments added during restoration", async () => {
  const put = vi.fn();
  const read = {
    result: [new File(["old"], "old.png", { type: "image/png" })],
    onsuccess: () => {},
  };
  const db = {
    onclose: () => {},
    transaction: () => {
      const tx = {
        oncomplete: () => {},
        objectStore: () => ({ get: () => read, put }),
      };
      void Promise.resolve().then(() => tx.oncomplete());
      return tx;
    },
  };
  const req = { result: db, onsuccess: () => {} };
  vi.stubGlobal("indexedDB", { open: () => req });
  vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:new").mockReturnValueOnce("blob:old");
  localStorage.setItem("agent-team.draft.w1", "restored");
  const sock = boot([]);
  try {
    await act(async () => {
      req.onsuccess();
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    attachImage("new.png");
    await act(async () => {
      read.onsuccess();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sock.frames().some((f) => f.type === "send_message")).toBe(false);
    expect(composer().value).toBe("restored");
    expect(
      [...document.querySelectorAll(".image-preview-item img")].map((el) => el.getAttribute("alt")),
    ).toEqual(["old.png", "new.png"]);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith(
      [read.result[0], expect.objectContaining({ name: "new.png" })],
      "w1",
    );
    expect(document.querySelector(".btn-primary-slot:disabled")).toBeNull();
  } finally {
    db.onclose();
  }
});

it("discards frames from an earlier Replay when the demo is restarted", async () => {
  boot([settled(1)]);
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByTitle(/^Replay rendering demo/));
    await act(async () => {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(100);
    });
  }
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(scroller().querySelectorAll(".system-message")).toHaveLength(1);
});

it("selects Replay when its workspace exists and keeps the original draft", async () => {
  boot([settled(1)]);
  fireEvent.change(composer(), { target: { value: "my draft" } });
  fireEvent.click(screen.getByTitle(/^Replay rendering demo/));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  act(() => {
    vi.advanceTimersByTime(600);
  });
  expect(document.querySelector(".panel-title")?.textContent).toContain("Replay Demo");
  expect(composer().value).toBe("");
  fireEvent.click(screen.getByText("tmp", { selector: ".ws-group-label" }));
  selectWorkspace("w");
  act(() => {
    vi.advanceTimersByTime(600);
  });
  expect(composer().value).toBe("my draft");
});

it("saves live drafts including a pending IME value and a quote across reloads and clears on send", async () => {
  boot([settled(1)], { others: ["w2"] });
  fireEvent.change(composer(), { target: { value: "first" } });
  expect(localStorage.getItem("agent-team.draft.w1")).toBe("first");
  fireEvent.click(screen.getByTitle("Quote this message"));
  selectWorkspace("w2");
  fireEvent.change(composer(), { target: { value: "second" } });
  selectWorkspace("w");
  composer().value = "first 输入";
  window.dispatchEvent(new Event("pagehide"));
  expect(localStorage.getItem("agent-team.draft.w1")).toBe("first 输入");
  cleanup();
  boot([settled(1)], { others: ["w2"] });
  expect(composer().value).toBe("first 输入");
  expect(document.querySelector(".quote-bar")).toBeTruthy();
  fireEvent.keyDown(composer(), { key: "Enter" });
  await act(async () => {});
  expect(localStorage.getItem("agent-team.draft.w1")).toBeNull();
  expect(localStorage.getItem("agent-team.draft.quote.w1")).toBeNull();
  selectWorkspace("w2");
  expect(composer().value).toBe("second");
});
it("clears only permanently deleted drafts, including inactive workspaces", () => {
  const socket = boot([settled(1)], { others: ["w2"] });
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  fireEvent.change(composer(), { target: { value: "remove me" } });
  fireEvent.click(document.querySelector(".btn-quote")!);
  attachImage("first.png");
  selectWorkspace("w2");
  fireEvent.change(composer(), { target: { value: "keep me" } });
  attachImage("second.png");
  socket.receive({ type: "workspace_archived", workspaceId: "w1", archivedAt: 1 });
  socket.receive({ type: "workspace_unarchived", workspaceId: "w1" });
  selectWorkspace("w");
  expect(composer().value).toBe("remove me");
  expect(screen.getByAltText("first.png")).toBeTruthy();
  expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
  selectWorkspace("w2");
  expect(release).not.toHaveBeenCalled();
  socket.receive({ type: "workspace_deleted", workspaceId: "w1" });
  expect(release.mock.calls).toEqual([["blob:first"]]);
  expect(composer().value).toBe("keep me");
  expect(screen.getByAltText("second.png")).toBeTruthy();
  openSocket(socket, [AGENT], ["w2"]);
  selectWorkspace("w");
  expect(composer().value).toBe("");
  expect(document.querySelector(".image-preview-strip, .quote-bar")).toBeNull();
  selectWorkspace("w2");
  socket.receive({ type: "workspace_deleted", workspaceId: "w2" });
  expect(release.mock.calls).toEqual([["blob:first"], ["blob:second"]]);
  expect(composer().value).toBe("");
});

it("releases a deleted preview once even if an upload completes later", async () => {
  const socket = boot([], { others: ["w2"] });
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:preview")
    .mockReturnValueOnce("blob:compress");
  const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let finish!: (response: Response) => void;
  const fetch = vi.fn().mockReturnValue(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  vi.stubGlobal("fetch", fetch);
  attachImage("pending.png");
  fireEvent.keyDown(composer(), { key: "Enter" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  socket.receive({ type: "workspace_deleted", workspaceId: "w1" });
  expect(release).toHaveBeenCalledWith("blob:preview");
  await act(async () => {
    finish(Response.json({ name: "pending.png", url: "uploaded" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(release.mock.calls.filter(([url]) => url === "blob:preview")).toHaveLength(1);
});

it.each(["one-dark", "lagoon", "bloom"])(
  "restores the selected workspace and its draft from browser history in %s",
  (theme) => {
    const stop = startAppearance();
    try {
      updateAppearance({ theme });
      const sock = boot([settled(1)], { others: ["w2"] });
      expect(location.hash).toBe("#/workspace/w1");
      fireEvent.change(composer(), { target: { value: "draft in a" } });
      const prior = history.state as unknown;
      selectWorkspace("w2");
      expect(location.hash).toBe("#/workspace/w2");
      fireEvent.change(composer(), { target: { value: "draft in b" } });
      const later = history.state as unknown;
      const restore = (state: unknown, id: string) =>
        act(() => {
          history.replaceState(state, "", "#/workspace/" + id);
          window.dispatchEvent(new PopStateEvent("popstate", { state }));
        });
      restore(prior, "w1");
      expect(composer().value).toBe("draft in a");
      restore(later, "w2");
      expect(composer().value).toBe("draft in b");
      expect(FakeSocket.instances).toEqual([sock]);
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  },
);

describe("cold links", () => {
  function init(hash: string) {
    history.replaceState(null, "", hash);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ version: "v", groups: [] })));
    render(<App />);
    const sock = FakeSocket.instances.at(-1)!;
    act(() => sock.open());
    sock.receive({
      type: "init",
      hosts: [{ id: "local", type: "local", connected: true, label: "Local" }],
      workspaces: [{ ...portableWorkspace, hostId: "local", portable: false }],
      projects: [],
      config: {
        presets: [],
        models: [{ id: "gpt-6.3-astra", label: "GPT", backend: "codex" }],
        commands: [],
        hosts: {},
      },
    });
    return sock;
  }
  it("waits for actual models before adding a member", () => {
    const sock = init("#/workspace/w1/add-agent");
    fireEvent.click(screen.getByText("Add"));
    expect(sock.frames().find((f) => f.type === "add_agent")).toMatchObject({
      workspaceId: "w1",
      model: "gpt-6.3-astra",
    });
  });
  it.each(["#/workspace/deleted/add-agent", "#/project/deleted/board"])(
    "removes stale targets for %s",
    (hash) => {
      init(hash);
      expect(location.hash).toBe("#/workspace/w1");
      expect(screen.queryByText("Add Agent")).toBeNull();
    },
  );
  it("keeps the requested settings page until host discovery", async () => {
    init("#/settings/accounts");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(location.hash).toBe("#/settings/accounts");
    expect(screen.getByText("Accounts").getAttribute("aria-pressed")).toBe("true");
  });
});
it("opens shared settings links and keeps the current theme and tab in sync", async () => {
  history.replaceState(null, "", "#/settings/appearance");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ version: "v", groups: [] })));
  const stop = startAppearance();
  try {
    boot([settled(1)]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const select = screen.getByLabelText("Theme");
    fireEvent.change(select, { target: { value: "bloom" } });
    expect(location.hash).toBe("#/settings/appearance");
    expect(screen.getByLabelText("Theme")).toBe(select);
    fireEvent.click(screen.getByText("General"));
    expect(location.hash).toBe("#/settings/general");
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("allows a shared message link to land in the built-in local preview", async () => {
  const { MOCK_WORKSPACES } = await import("../src/dev/mockData");
  const preview = MOCK_WORKSPACES.find((w) => w.messages.length)!;
  expect(preview.messagesLoaded).toBe(true);
  expect(preview.messages.some((m) => m.kind === "user")).toBe(true);
});

it("lands a message link instead of scrolling the workspace to its end", () => {
  history.replaceState(null, "", "#/workspace/w1/message/s1");
  boot([settled(1), settled(2)]);
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(document.querySelector("#msg-s1")!.classList).toContain("message-highlight");
  expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "center" });
});

it("retains the connection and route when a plugin supplies just the sidebar", () => {
  themes.push({
    id: "alternate",
    name: "Alternate",
    defaults: { font: "mono", size: 14 },
    Sidebar: ({ activeWsId, onSettings }) => (
      <button onClick={onSettings}>Alternate {activeWsId}</button>
    ),
  });
  try {
    const sock = boot([settled(1)]);
    fireEvent.change(composer(), { target: { value: "still here" } });
    act(() => updateAppearance({ theme: "alternate" }));
    expect(screen.getByText("Alternate w1")).toBeTruthy();
    expect(location.hash).toBe("#/workspace/w1");
    expect(composer().value).toBe("still here");
    expect(FakeSocket.instances).toEqual([sock]);
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    themes.pop();
  }
});

it("lets a theme replace the entire UI without reconnecting or discarding settings", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ version: "v", groups: [] }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  themes.push({
    id: "minimal",
    name: "Minimal",
    defaults: { font: "system", size: 14 },
    Root: ({ server, openSettings }) => (
      <button onClick={openSettings}>Minimal workspace {server.workspaces[0].name}</button>
    ),
  });
  try {
    const socket = boot([settled(1)], { others: ["w2"] });
    selectWorkspace("w2");
    fireEvent.change(composer(), { target: { value: "other workspace" } });
    selectWorkspace("w");
    fireEvent.change(composer(), { target: { value: "unfinished" } });
    fireEvent.click(document.querySelector(".btn-quote")!);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    attachImage("draft.png");
    await act(async () => {
      fireEvent.click(screen.getByTitle("Settings"));
      await vi.advanceTimersByTimeAsync(0);
    });
    const dialog = screen.getByRole("dialog");
    fireEvent.change(screen.getByLabelText(/Archive idle/), { target: { value: "42" } });
    fireEvent.click(screen.getByText("Appearance"));
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "minimal" } });
    expect(document.querySelector(".app")).toBeNull();
    expect(screen.getByText("Minimal workspace w")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "one-dark" } });
    expect(document.querySelector(".app")).toBeTruthy();
    expect(composer().value).toBe("unfinished");
    expect(screen.getByAltText("draft.png").getAttribute("src")).toBe("blob:preview");
    expect(release).not.toHaveBeenCalled();
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
    selectWorkspace("w2");
    expect(composer().value).toBe("other workspace");
    expect(screen.queryByAltText("draft.png")).toBeNull();
    expect(document.querySelector(".quote-bar")).toBeNull();
    selectWorkspace("w");
    expect(screen.getByAltText("draft.png")).toBeTruthy();
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
    fireEvent.click(screen.getByText("General"));
    expect(screen.getByLabelText<HTMLInputElement>(/Archive idle/).value).toBe("42");
    expect(FakeSocket.instances).toEqual([socket]);
    expect(socket.readyState).toBe(FakeSocket.OPEN);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    themes.pop();
  }
});

it("keeps drafts when another tab or a breakpoint replaces the root", () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  let stored: string | null = JSON.stringify({ theme: "one-dark" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "agent-team.appearance" ? stored : null),
    setItem: () => {},
    removeItem: () => {},
  });
  const stop = startAppearance();
  themes.push({ ...themes[0], id: "wide", devices: ["desktop"], Root: () => <div>Wide UI</div> });
  try {
    boot([]);
    fireEvent.change(composer(), { target: { value: "stay here" } });
    stored = JSON.stringify({ theme: "wide" });
    fireEvent(window, new StorageEvent("storage", { key: "agent-team.appearance" }));
    expect(screen.getByText("Wide UI")).toBeTruthy();
    act(() => {
      media.matches = true;
      media.dispatchEvent(new Event("change"));
    });
    expect(document.documentElement.dataset.theme).toBe("bloom");
    expect(composer().value).toBe("stay here");
  } finally {
    stored = null;
    fireEvent(window, new StorageEvent("storage"));
    themes.pop();
    stop();
  }
});

it("remeasures the classic draft and follows only the pinned end on local and remote type changes", () => {
  const classic = JSON.stringify({ theme: "one-dark" });
  let stored = classic;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "agent-team.appearance" ? stored : null),
    setItem: () => {},
    removeItem: () => {},
  });
  const stop = startAppearance();
  try {
    boot([settled(1)]);
    const style = document.documentElement.style;
    const large = () => style.getPropertyValue("--font-size") === "18px";
    const box = scroller();
    const geo = { top: 1000, height: 1500, client: 500 };
    fakeGeometry(box, geo);
    Object.defineProperty(box, "scrollHeight", { get: () => (large() ? 1860 : 1500) });
    Object.defineProperty(composer(), "scrollHeight", {
      get: () =>
        style.getPropertyValue("--font-ui").startsWith("system-ui") ? 72 : large() ? 94 : 54,
    });
    fireEvent.change(composer(), { target: { value: "x".repeat(154) } });
    expect(composer().style.height).toBe("54px");
    act(() => updateAppearance({ size: 18 }));
    expect(composer().style.height).toBe("94px");
    expect(geo.top).toBe(1860);
    geo.top = 300;
    fireEvent.scroll(box);
    stored = JSON.stringify({ theme: "one-dark", size: 18, font: "system" });
    fireEvent(window, new StorageEvent("storage", { key: "agent-team.appearance" }));
    expect(composer().style.height).toBe("72px");
    expect(geo.top).toBe(300);
    geo.top = 1360;
    fireEvent.scroll(box);
    stored = classic;
    fireEvent(window, new StorageEvent("storage"));
    expect(composer().style.height).toBe("54px");
    expect(geo.top).toBe(1500);
  } finally {
    stop();
  }
});

describe("render cost of a live transcript", () => {
  // MessageItem formats its timestamp once per render.
  const renders = () => {
    const spy = vi.spyOn(Date.prototype, "toLocaleTimeString");
    return () => {
      const n = spy.mock.calls.length;
      spy.mockClear();
      return n;
    };
  };

  it("re-renders only the message that changed", () => {
    const sock = boot([1, 2, 3, 4, 5].map(settled).concat(live));
    const count = renders();
    sock.receive(delta("x"));
    frame();
    expect(count()).toBe(1);

    // The 3 s status broadcast and typing touch no message.
    sock.receive({
      type: "system_status",
      osName: "linux",
      osArch: "x64",
      cpuModel: "cpu",
      cpuCores: 8,
      cpuUsage: 12,
      memTotal: 100,
      memUsed: 50,
      uptime: 1,
      hostname: "h",
      quota: [],
    });
    for (const text of ["f", "fix", "fix @", "fix @Al"]) {
      fireEvent.change(composer(), { target: { value: text, selectionStart: text.length } });
    }
    expect(count()).toBe(0);

    // The activity label ticks every second during a long tool: only the
    // streaming message shows it.
    sock.receive({
      type: "agent_activity",
      workspaceId: "w1",
      agentId: "a1",
      activity: "Bash · 3s",
    });
    expect(count()).toBe(1);
    expect(document.querySelector("#msg-live .activity-label")!.textContent).toBe("Bash · 3s");
  });
});

describe("composer", () => {
  it("names each agent's model in the @ list as the agent cards do", () => {
    const cursor = { ...AGENT, id: "a2", name: "Isla", model: "cursor/composer-2.5" };
    boot([], { agents: [AGENT, cursor] });
    fireEvent.change(composer(), { target: { value: "@", selectionStart: 1 } });
    const models = [...document.querySelectorAll(".mention-model")].map((e) => e.textContent);
    expect(models).toEqual(["opus 5.5", "composer 2.5"]);
  });

  it("keeps the draft when the message could not be sent", async () => {
    const sock = boot([settled(1)]);
    sock.drop();
    fireEvent.change(composer(), { target: { value: "a long prompt" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    expect(composer().value).toBe("a long prompt");
    expect(document.querySelector(".error-toast")!.textContent).toMatch(/not connected/i);
    expect(sock.frames().filter((f) => f.type === "send_message")).toEqual([]);
  });

  it("leaves another workspace's draft alone when a held send completes", async () => {
    const sock = boot([], { others: ["w2"] });
    selectWorkspace("w2");
    fireEvent.change(composer(), { target: { value: "w2 draft" } });
    selectWorkspace("w");
    // The phone wakes: a liveness probe is in flight when send is tapped.
    setVisibility("hidden");
    setVisibility("visible");
    expect(sock.frames().at(-1)).toEqual({ type: "ping" });
    fireEvent.change(composer(), { target: { value: "hello" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    selectWorkspace("w2");
    sock.receive({ type: "pong" });
    await act(async () => {});
    expect(sock.frames()).toContainEqual(
      expect.objectContaining({ type: "send_message", workspaceId: "w1", content: "hello" }),
    );
    expect(composer().value).toBe("w2 draft");
    // The sent text does not come back with its workspace.
    selectWorkspace("w");
    expect(composer().value).toBe("");
  });

  it("keeps what was typed while a send was held", async () => {
    const sock = boot([]);
    setVisibility("visible");
    fireEvent.change(composer(), { target: { value: "hello" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    fireEvent.change(composer(), { target: { value: "hello, and one more thing" } });
    sock.receive({ type: "pong" });
    await act(async () => {});
    expect(composer().value).toBe("hello, and one more thing");
  });

  it("clears the draft once the message is sent", async () => {
    const sock = boot([settled(1)]);
    fireEvent.change(composer(), { target: { value: "go" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
    expect(composer().value).toBe("");
    expect(sock.frames().filter((f) => f.type === "send_message")).toMatchObject([
      { content: "go" },
    ]);
  });
});

describe("scrolling", () => {
  it("keeps a drag after the keyboard has already pinned a shorter viewport", () => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly resize: () => void) {}
        observe(el: Element) {
          observers.set(el, this.resize);
        }
        disconnect() {}
      },
    );
    boot([live]);
    const geo = { top: 1000, height: 1600, client: 600 };
    fakeGeometry(scroller(), geo);
    const resize = observers.get(scroller())!;
    resize();
    geo.client = 300;
    geo.top = 1160;
    resize();
    expect(geo.top).toBe(1160);
    geo.top = 1300;
    geo.client = 250;
    resize();
    expect(geo.top).toBe(geo.height);
  });

  it("follows a growing reply while the reader is at the bottom", () => {
    const sock = boot([settled(1), live]);
    const geo = { top: 1000, height: 1500, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.scroll(scroller());
    for (let i = 0; i < 3; i++) {
      geo.height += 100;
      sock.receive(delta(`line ${i}\n\n`));
      frame();
      expect(geo.top).toBe(geo.height);
    }
  });

  it("lets a reader drag back up a little while a reply streams", () => {
    const sock = boot([live]);
    const geo = { top: 1000, height: 1500, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.scroll(scroller());
    // One touch-move step up: far less than "scrolled up".
    geo.top = 960;
    fireEvent.scroll(scroller());
    geo.height += 20;
    sock.receive(delta("more "));
    frame();
    expect(geo.top).toBe(960);
    // Back at the bottom, it follows again.
    geo.top = geo.height - geo.client;
    fireEvent.scroll(scroller());
    geo.height += 20;
    sock.receive(delta("again "));
    frame();
    expect(geo.top).toBe(geo.height);
  });

  it("does not pull an opened step box away when its details arrive", () => {
    const last: Message = { ...settled(1), detail: "summary" };
    const sock = boot([last]);
    const geo = { top: 1000, height: 1500, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.scroll(scroller());
    fireEvent.click(document.querySelector(".step-header")!);
    expect(sock.frames()).toContainEqual(
      expect.objectContaining({ type: "load_message_details", messageId: "s1" }),
    );
    // The full body makes the opened box taller.
    geo.height += 800;
    sock.receive({
      type: "message_details",
      workspaceId: "w1",
      messageId: "s1",
      events: [
        {
          kind: "tool_use",
          content: "**Bash**\n```bash\n" + "echo x\n".repeat(40) + "```",
          toolUseId: "t1",
          contentOffset: 0,
        },
      ],
    });
    frame();
    expect(geo.top).toBe(1000);
  });

  it("leaves a reader who scrolled up where they are", () => {
    const sock = boot([settled(1), live]);
    const geo = { top: 200, height: 3000, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.scroll(scroller());
    scrollIntoView.mockClear();
    sock.receive(delta("more"));
    frame();
    expect(geo.top).toBe(200);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("keeps the reader's place and the draft's caret across a reconnect", () => {
    const sock = boot([settled(1)]);
    const geo = { top: 200, height: 3000, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.scroll(scroller());
    fireEvent.change(composer(), { target: { value: "half a thought" } });
    composer().setSelectionRange(4, 4);
    scrollIntoView.mockClear();

    sock.drop();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    const next = FakeSocket.instances.at(-1)!;
    openSocket(next, [AGENT]);
    frame();

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(composer().value).toBe("half a thought");
    expect(composer().selectionStart).toBe(4);
    // The newest page is still resynced on the new socket.
    expect(next.frames()).toContainEqual(
      expect.objectContaining({ type: "load_messages", workspaceId: "w1" }),
    );
  });

  it("resyncs the conversation when disconnect and reconnect commit together", () => {
    const sock = boot([settled(1)]);
    act(() => {
      sock.drop();
      vi.advanceTimersByTime(2001);
      openSocket(FakeSocket.instances.at(-1)!, [AGENT]);
    });
    const next = FakeSocket.instances.at(-1)!;
    expect(next).not.toBe(sock);
    expect(next.frames().filter((f) => f.type === "load_messages")).toEqual([
      expect.objectContaining({ workspaceId: "w1" }),
    ]);
  });
});

describe("portable history", () => {
  const loads = (sock: FakeSocket) =>
    sock
      .frames()
      .filter((f) => f.type === "load_messages")
      .map((f) => [f.workspaceId, f.before]);

  it("resyncs just the open portable conversation when the device comes back", () => {
    render(<App />);
    const sock = openPortable(true);
    const update = (online: boolean) =>
      sock.receive({ type: "hosts_update", hosts: [desktop(online)] });
    sock.receive({ type: "workspace_messages", workspaceId: "w1", messages: [live] });
    fireEvent.change(composer(), { target: { value: "my draft" } });
    update(false);
    sock.receive({
      type: "workspace_updated",
      workspace: { ...portableWorkspace, lastMessageAt: 8000 },
    });
    expect(loads(sock)).toEqual([["w1", undefined]]);
    update(true);
    update(true);
    expect(loads(sock)).toEqual([
      ["w1", undefined],
      ["w1", undefined],
    ]);
    sock.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      messages: [{ ...live, content: "Finished elsewhere", status: "done" }],
    });
    expect(scroller().textContent).toContain("Finished elsewhere");
    expect(composer().value).toBe("my draft");
    selectWorkspace("w2");
    update(false);
    update(true);
    selectWorkspace("w");
    update(true);
    expect(loads(sock).slice(2)).toEqual([
      ["w2", undefined],
      ["w1", undefined],
    ]);
    act(() => {
      update(false);
      update(true);
    });
    expect(loads(sock).slice(4)).toEqual([["w1", undefined]]);
  });

  it("retries the uncached page after a delayed device connection, once per reconnect", () => {
    localStorage.setItem("activeWsId", "w1");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<App />);
    const sock = openPortable(false);
    expect(loads(sock)).toEqual([["w1", undefined]]);
    const marks = () => sock.frames().filter((f) => f.type === "mark_seen");
    expect(marks()).toHaveLength(0);
    sock.receive({ type: "hosts_update", hosts: [desktop(true)] });
    expect(loads(sock)).toHaveLength(2);
    expect(marks()).toHaveLength(1);
    sock.receive({ type: "hosts_update", hosts: [desktop(false)] });
    sock.drop();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const fresh = openPortable(true);
    expect(loads(fresh)).toEqual([["w1", undefined]]);
  });
});

describe("search jumps", () => {
  it("reissues the current query after a batched reconnect", () => {
    const sock = boot([settled(1)]);
    fireEvent.change(document.querySelector(".search-bar input")!, {
      target: { value: "needle" },
    });
    act(() => {
      vi.advanceTimersByTime(201);
    });
    expect(sock.frames()).toContainEqual({ type: "search", query: "needle" });
    act(() => {
      sock.drop();
      vi.advanceTimersByTime(2001);
      openSocket(FakeSocket.instances.at(-1)!, [AGENT]);
    });
    act(() => {
      vi.advanceTimersByTime(201);
    });
    expect(FakeSocket.instances.at(-1)!.frames()).toContainEqual({
      type: "search",
      query: "needle",
    });
  });

  function searchAndOpen(
    sock: FakeSocket,
    hit: { messageId: string; timestamp: number },
    workspaceId = "w1",
  ) {
    fireEvent.change(document.querySelector(".search-bar input")!, {
      target: { value: "needle" },
    });
    sock.receive({
      type: "search_results",
      query: "needle",
      hits: [{ workspaceId, workspaceName: workspaceId, snippet: "needle", ...hit }],
    });
    fireEvent.click(document.querySelector(".search-result-item")!);
    frame();
  }

  const page = (ids: number[]): Message[] =>
    ids.map((i) => ({ ...settled(i), id: `m${i}`, timestamp: i }));

  it("waits for a fresh page even when the target workspace has a cached hit", () => {
    const sock = boot(page([1]), { others: ["w2"] });
    const respond = (ids: number[]) =>
      sock.receive({
        type: "workspace_messages",
        workspaceId: "w2",
        hasMore: false,
        messages: page(ids),
      });
    respond([42]);
    searchAndOpen(sock, { messageId: "m42", timestamp: 42 }, "w2");
    expect(document.querySelector("#msg-m42.message-highlight")).toBeNull();
    expect(document.querySelector(".info-toast")).toBeNull();
    respond([43]);
    expect(document.querySelector(".info-toast")?.textContent).toContain(
      "no longer in the history",
    );
  });

  it("keeps the initial older page request pending when a latest page arrives again", () => {
    const sock = boot(page([100, 101]), { hasMore: true });
    searchAndOpen(sock, { messageId: "m10", timestamp: 10 });
    sock.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      hasMore: true,
      messages: page([100, 101]),
    });
    expect(
      sock.frames().filter((f) => f.type === "load_messages" && f.before === 100),
    ).toHaveLength(1);
  });

  it("pages back to a hit older than the loaded window, then highlights it", () => {
    const sock = boot(page([100, 101, 102]), { hasMore: true });
    searchAndOpen(sock, { messageId: "m10", timestamp: 10 });
    const asked = sock.frames().filter((f) => f.type === "load_messages" && f.before != null);
    expect(asked).toMatchObject([{ workspaceId: "w1", before: 100 }]);
    sock.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      before: 100,
      hasMore: true,
      messages: page([10, 11, 99]),
    });
    frame();
    expect(document.querySelector("#msg-m10")!.classList).toContain("message-highlight");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "center" });
  });

  it("is dropped when the reader leaves the workspace before it lands", () => {
    const sock = boot(page([100, 101]), { hasMore: true, others: ["w2"] });
    searchAndOpen(sock, { messageId: "m10", timestamp: 10 });
    selectWorkspace("w2");
    sock.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      before: 100,
      hasMore: true,
      messages: page([50, 51]),
    });
    frame();
    const olderAsks = () =>
      sock.frames().filter((f) => f.type === "load_messages" && f.before != null).length;
    const asked = olderAsks();
    selectWorkspace("w");
    frame();
    expect(olderAsks()).toBe(asked);
  });

  it("gives up after a bounded number of pages", () => {
    const sock = boot(page([10_000]), { hasMore: true });
    searchAndOpen(sock, { messageId: "ancient", timestamp: 1 });
    let asks = 0;
    for (;;) {
      const older = sock.frames().filter((f) => f.type === "load_messages" && f.before != null);
      if (older.length === asks) break;
      const before = older[asks++].before as number;
      sock.receive({
        type: "workspace_messages",
        workspaceId: "w1",
        before,
        hasMore: true,
        messages: page([before - 2, before - 1]),
      });
      frame();
      if (asks > 50) throw new Error("never gives up");
    }
    expect(asks).toBe(10);
    expect(document.querySelector(".info-toast")!.textContent).toMatch(/no longer/);
  });

  it("says so when the hit is no longer in the history", () => {
    const sock = boot(page([100]), { hasMore: true });
    searchAndOpen(sock, { messageId: "gone", timestamp: 10 });
    sock.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      before: 100,
      hasMore: false,
      messages: page([5]),
    });
    frame();
    expect(document.querySelector(".info-toast")!.textContent).toMatch(/no longer/);
  });
});

describe("agent avatars", () => {
  it("shows a geometric avatar for a quoted agent with a saved preset path", () => {
    boot([settled(1)], { agents: [{ ...AGENT, avatar: "avatars/Alice.jpg" }] });
    fireEvent.click(document.querySelector(".btn-quote")!);
    const who = document.querySelector(".quote-bar-agent")!;
    expect(who.textContent.trim()).toBe("Alice");
    expect(who.textContent).not.toContain("avatars/");
    expect(who.querySelector("[data-glyph] svg")).not.toBeNull();
    expect(who.querySelector("img")).toBeNull();
  });

  it("keeps a quoted agent's custom image", () => {
    const avatar = "avatars/custom.png";
    boot([settled(1)], { agents: [{ ...AGENT, avatar }] });
    fireEvent.click(document.querySelector(".btn-quote")!);
    const who = document.querySelector(".quote-bar-agent")!;
    expect(who.textContent.trim()).toBe("Alice");
    expect(who.querySelector("img")?.getAttribute("src")).toBe(avatar);
  });
});

describe("the sidebar drawer", () => {
  it("takes the second tap of a double tap on a session as it closes", () => {
    boot([settled(1)], { others: ["w2"] });
    fireEvent.click(document.querySelector(".mobile-menu-btn")!);
    selectWorkspace("w2");
    expect(document.querySelector(".sidebar-open")).toBeNull();
    const shield = document.querySelector(".sidebar-overlay.closing")!;
    expect(shield).not.toBeNull();
    // Above the drawer sliding away, not only the page.
    expect(css).toMatch(/\.sidebar-overlay\.closing \{[^}]*z-index: 101;/);
    fireEvent.click(shield);
    expect(document.querySelector(".sidebar-open")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector(".sidebar-overlay")).toBeNull();
  });
});

// A server that pages exactly like index.ts: `limit` messages older than
// `before` plus every message tied at `before`; hasMore when older remain.
describe("search jumps against the server's paging", () => {
  const message = (i: number, ts: number): Message => ({
    id: `m${i}`,
    kind: "agent",
    agentId: "a1",
    content: `needle ${i}`,
    timestamp: ts,
    status: "done",
  });

  function serve(all: Message[], req: Record<string, unknown>) {
    const before = (req.before as number) ?? Infinity;
    const limit = Math.min((req.limit as number) ?? 50, 200);
    const older = before === Infinity ? all : all.filter((m) => m.timestamp < before);
    const tied = before === Infinity ? [] : all.filter((m) => m.timestamp === before);
    return {
      type: "workspace_messages",
      workspaceId: "w1",
      messages: [...older.slice(-limit), ...tied],
      hasMore: older.length > limit,
      before: before === Infinity ? null : before,
    };
  }

  // Answers, in order, every load_messages sent on `sock` and not answered
  // yet, including the ones sent in reaction, until the app stops asking.
  function answerAll(sock: FakeSocket, all: () => Message[]) {
    let answered = 0;
    for (let rounds = 0; ; rounds++) {
      const asks = sock.frames().filter((f) => f.type === "load_messages");
      if (answered === asks.length) return;
      if (rounds > 50) throw new Error("the app never stops paging");
      sock.receive(serve(all(), asks[answered++]));
      frame();
    }
  }

  function searchAndOpen(sock: FakeSocket, hit: Message) {
    fireEvent.change(document.querySelector(".search-bar input")!, {
      target: { value: "needle" },
    });
    sock.receive({
      type: "search_results",
      query: "needle",
      hits: [
        {
          workspaceId: "w1",
          workspaceName: "w",
          snippet: "needle",
          messageId: hit.id,
          timestamp: hit.timestamp,
        },
      ],
    });
    fireEvent.click(document.querySelector(".search-result-item")!);
    frame();
  }

  const renderedIds = () =>
    [...document.querySelectorAll("[id^=msg-]")].map((e) => e.id.slice("msg-".length));

  it("reaches an old hit through tie groups split across pages, with no gap or duplicate", () => {
    // Three messages per millisecond: page edges fall inside groups.
    const all = Array.from({ length: 1000 }, (_, i) => message(i, 1000 + Math.floor(i / 3)));
    render(<App />);
    const sock = FakeSocket.instances.at(-1)!;
    openSocket(sock, [AGENT]);
    answerAll(sock, () => all);
    searchAndOpen(sock, all[5]);
    answerAll(sock, () => all);
    expect(renderedIds()).toEqual(all.map((m) => m.id));
    expect(document.querySelector("#msg-m5")!.classList).toContain("message-highlight");
  }, 30_000);

  it("keeps the history in order when an older page is answered after a resync", () => {
    // Loaded m100..m149; the jump's older-page request goes out, then the
    // socket drops before the reply and 100 more messages are written.
    let all = Array.from({ length: 150 }, (_, i) => message(i, 1000 + i));
    render(<App />);
    const first = FakeSocket.instances.at(-1)!;
    openSocket(first, [AGENT]);
    answerAll(first, () => all);
    searchAndOpen(first, all[10]);
    expect(first.frames()).toContainEqual(
      expect.objectContaining({ type: "load_messages", before: 1100 }),
    );
    first.drop();
    all = [...all, ...Array.from({ length: 100 }, (_, i) => message(150 + i, 1150 + i))];
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    const next = FakeSocket.instances.at(-1)!;
    openSocket(next, [AGENT]);
    frame();
    // The newest page, then the jump's now stale older page.
    expect(
      next
        .frames()
        .filter((f) => f.type === "load_messages")
        .map((f) => f.before ?? null),
    ).toEqual([null, 1100]);
    answerAll(next, () => all);
    expect(renderedIds()).toEqual(all.map((m) => m.id));
  });
});

describe("files panel", () => {
  const fetchMock = vi.fn((url: string) => {
    const path = new URLSearchParams(url.split("?")[1]).get("path")!;
    const view =
      path === "."
        ? {
            kind: "dir",
            path: "/tmp",
            truncated: false,
            entries: [{ name: "b.ts", dir: false, size: 3 }],
          }
        : path.endsWith(".png")
          ? { kind: "image", path: `/tmp/${path}`, size: 10 }
          : { kind: "text", path: `/tmp/${path}`, size: 3, content: "hi\n", truncated: false };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(view) });
  });
  beforeEach(() => vi.stubGlobal("fetch", fetchMock));
  afterEach(() => vi.unstubAllGlobals());

  const panel = () => document.querySelector('aside[aria-label="Files"]');
  const lastFetch = () => fetchMock.mock.calls.at(-1)![0];

  it.each(["search", "file quote", "workspace"])(
    "reveals the desktop Bloom conversation for a %s action while My messages is open",
    async (action) => {
      vi.stubGlobal("matchMedia", (query: string) =>
        Object.assign(new EventTarget(), { matches: query.includes("reduce") }),
      );
      const stop = startAppearance();
      try {
        updateAppearance({ theme: "bloom" });
        const sock = boot([{ ...settled(1), id: "reply", content: "Changed `src/a.ts:3`." }]);
        const input = composer();
        fireEvent.change(input, { target: { value: "context first" } });
        if (action === "file quote") {
          fireEvent.click(document.querySelector(".message-content .file-ref")!);
          await act(async () => {});
        }
        fireEvent.click(document.querySelector(".sent-entry")!);
        await act(async () => vi.dynamicImportSettled());
        expect(document.querySelector(".sent-view")).toBeTruthy();
        if (action === "file quote") {
          act(() => {
            const range = document.createRange();
            range.selectNodeContents(panel()!.querySelector(".code-text")!);
            document.getSelection()!.removeAllRanges();
            document.getSelection()!.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
          });
          fireEvent.click(panel()!.querySelector(".fp-ask")!);
        } else if (action === "search") {
          fireEvent.change(document.querySelector(".search-bar input")!, {
            target: { value: "Changed" },
          });
          sock.receive({
            type: "search_results",
            query: "Changed",
            hits: [
              {
                workspaceId: "w1",
                workspaceName: "w",
                snippet: "Changed",
                messageId: "reply",
                timestamp: 1,
              },
            ],
          });
          fireEvent.click(document.querySelector(".search-result-item")!);
        } else selectWorkspace("w");
        frame();
        expect(document.querySelector(".sent-view")).toBeNull();
        expect(input.closest("[inert]")).toBeNull();
        if (action === "file quote") {
          expect(input.value).toContain("context first\n\n`src/a.ts:1`");
          expect(document.activeElement).toBe(input);
        } else expect(input.value).toBe("context first");
        if (action === "search")
          expect(document.querySelector("#msg-reply.message-highlight")).toBeTruthy();
      } finally {
        act(() => updateAppearance({ theme: "one-dark" }));
        stop();
      }
    },
  );
  it("loads a local image only when the reader opens it", async () => {
    fetchMock.mockClear();
    boot([{ ...settled(1), content: "![chart](plots/a%20b.png)" }]);
    expect(document.querySelector(".message-content img")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.startsWith("api/file?"))).toBe(false);

    fireEvent.click(document.querySelector(".message-content .file-ref")!);
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w1&path=plots%2Fa%20b.png");
    expect(panel()!.querySelector(".file-image img")?.getAttribute("src")).toBe(
      "api/file/raw?ws=w1&path=%2Ftmp%2Fplots%2Fa%20b.png",
    );
  });

  it("opens the workspace folder from the rail, and a file named in a reply", async () => {
    boot([{ ...settled(1), content: "Changed `src/a.ts:3`." }], { others: ["w2"] });
    fireEvent.click(document.querySelector('.side-rail [aria-label="Files"]')!);
    await act(async () => {});
    expect(panel()!.querySelector(".dir-view")).not.toBeNull();
    expect(lastFetch()).toBe("api/file?ws=w1&path=.");
    fireEvent.click(panel()!.querySelector(".side-panel-close")!);
    expect(panel()).toBeNull();

    fireEvent.click(document.querySelector(".message-content .file-ref")!);
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w1&path=src%2Fa.ts");
    expect(panel()!.querySelector(".code-mark")).not.toBeNull();

    // Another workspace's panel shows that workspace's folder.
    selectWorkspace("w2");
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w2&path=.");
    expect(panel()!.querySelector(".dir-view")).not.toBeNull();
  });
  it("quotes lines picked in a file into the composer, under their path", async () => {
    boot([{ ...settled(1), content: "Changed `src/a.ts:3`." }]);
    const input = document.querySelector("textarea")!;
    fireEvent.input(input, { target: { value: "context first" } });
    fireEvent.click(document.querySelector(".message-content .file-ref")!);
    await act(async () => {});
    const pickAll = () =>
      act(() => {
        const range = document.createRange();
        range.selectNodeContents(panel()!.querySelector(".code-text")!);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
    pickAll();
    fireEvent.click(panel()!.querySelector(".fp-ask")!);
    expect(input.value).toBe("context first\n\n`src/a.ts:1`\n```typescript\nhi\n```\n");
    expect(document.activeElement).toBe(input);
    expect(panel()).not.toBeNull();

    // A phone's panel covers the composer: it steps aside.
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: true,
      media,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    fireEvent.input(input, { target: { value: "" } });
    pickAll();
    fireEvent.click(panel()!.querySelector(".fp-ask")!);
    expect(input.value).toBe("`src/a.ts:1`\n```typescript\nhi\n```\n");
    expect(panel()).toBeNull();
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", fetchMock);

    // A panel maximised over the chat covers the composer too.
    fireEvent.click(document.querySelector(".message-content .file-ref")!);
    await act(async () => {});
    fireEvent.click(panel()!.querySelector(".side-panel-max")!);
    expect(panel()!.classList.contains("maximized")).toBe(true);
    pickAll();
    fireEvent.click(panel()!.querySelector(".fp-ask")!);
    expect(panel()!.classList.contains("maximized")).toBe(false);
  });

  it("keeps where the reader went in each session's panel", async () => {
    boot([settled(1)], { others: ["w2"] });
    fireEvent.click(document.querySelector('.side-rail [aria-label="Files"]')!);
    await act(async () => {});
    fireEvent.click(panel()!.querySelector(".dir-entry")!);
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w1&path=%2Ftmp%2Fb.ts");

    selectWorkspace("w2");
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w2&path=.");
    selectWorkspace("w");
    await act(async () => {});
    expect(lastFetch()).toBe("api/file?ws=w1&path=%2Ftmp%2Fb.ts");
    expect(panel()!.querySelector(".code-text")!.textContent).toBe("hi\n");
  });
});

describe("changes panel", () => {
  const urls: string[] = [];
  const fetchMock = vi.fn((url: string) => {
    urls.push(url);
    const body = url.startsWith("api/diff/file")
      ? { path: "src/a.ts", binary: false, truncated: false, diff: "@@ -1 +1 @@\n-a\n+b\n" }
      : url.startsWith("api/diff")
        ? {
            top: "/tmp",
            branch: "feature",
            base: "origin/main",
            against: "a".repeat(40),
            truncated: false,
            files: [{ path: "src/a.ts", status: "modified", added: 1, removed: 1 }],
          }
        : { kind: "text", path: "/tmp/src/a.ts", size: 2, content: "b\n", truncated: false };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  beforeEach(() => {
    urls.length = 0;
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const aside = (label: string) => document.querySelector(`aside[aria-label="${label}"]`);

  it("opens the session's changes from the rail, and a changed file in the Files panel", async () => {
    boot([settled(1)], { others: ["w2"] });
    fireEvent.click(document.querySelector('.side-rail [aria-label="Changes"]')!);
    await act(async () => {});
    expect(urls).toEqual(["api/diff?ws=w1&dir=%2Ftmp"]);
    const panel = aside("Changes")!;
    expect(panel.querySelector(".change-entry")).not.toBeNull();
    // Nothing to go back to, nor files to switch to.
    expect(panel.querySelector(".fp-up")).toBeNull();
    expect(panel.querySelector(".fp-toggle")).toBeNull();

    fireEvent.click(panel.querySelector(".change-entry")!);
    await act(async () => {});
    expect(panel.querySelector(".diff-view")).not.toBeNull();
    fireEvent.click(panel.querySelector('[title="Open the file"]')!);
    await act(async () => {});
    expect(aside("Changes")).toBeNull();
    expect(aside("Files")!.querySelector(".code-text")!.textContent).toBe("b\n");
    expect(urls.at(-1)).toBe("api/file?ws=w1&path=%2Ftmp%2Fsrc%2Fa.ts");

    // Another session's changes are its own.
    fireEvent.click(document.querySelector('.side-rail [aria-label="Changes"]')!);
    await act(async () => {});
    selectWorkspace("w2");
    await act(async () => {});
    expect(urls.at(-1)).toBe("api/diff?ws=w2&dir=%2Ftmp");
  });
});

describe("read state shared by every device", () => {
  // jsdom's document never has focus.
  let focused: MockInstance<() => boolean>;
  beforeEach(() => {
    focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  const row = (name: string) =>
    [...document.querySelectorAll(".task-item")].find(
      (el) => el.querySelector(".task-name-text")!.firstChild!.textContent === name,
    )!;
  const marks = (sock: FakeSocket) =>
    sock
      .frames()
      .filter((f) => f.type === "mark_seen")
      .map((f) => f.workspaceId);
  const newMessage = (workspaceId: string, id: string): unknown => ({
    type: "new_message",
    workspaceId,
    message: { ...settled(9), id },
  });

  it("marks the session on screen read, but not from a page in the background", () => {
    const sock = boot([settled(1)], { others: ["w2"] });
    expect(marks(sock)).toContain("w1");
    sock.sent = [];
    setVisibility("hidden");
    sock.receive(newMessage("w1", "n1"));
    expect(marks(sock)).toEqual([]);
    setVisibility("visible");
    expect(marks(sock)).toEqual(["w1"]);
    sock.sent = [];
    focused.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    sock.receive(newMessage("w1", "n2"));
    expect(marks(sock)).toEqual([]);
  });

  it("counts a session's new messages until any device shows it", () => {
    const sock = boot([settled(1)], { others: ["w2"] });
    sock.receive(newMessage("w2", "n1"));
    sock.receive(newMessage("w2", "n2"));
    expect(row("w2").querySelector(".unread-badge")!.textContent).toBe("2");
    sock.receive({ type: "workspace_seen", workspaceId: "w2" });
    expect(row("w2").querySelector(".unread-badge")).toBeNull();
  });

  const reconnect = (sock: FakeSocket) => {
    sock.drop();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    return FakeSocket.instances.at(-1)!;
  };

  it("marks again after a reconnect when a mark went into a dead socket", () => {
    const sock = boot([settled(1)]);
    setVisibility("hidden");
    sock.receive(newMessage("w1", "n1"));
    sock.close();
    setVisibility("visible");
    const next = reconnect(sock);
    act(() => next.open());
    next.receive({
      type: "init",
      workspaces: [
        {
          id: "w1",
          name: "w",
          project: "p",
          hostId: "local",
          cwd: "/tmp",
          agents: [AGENT],
          messages: [],
          createdAt: 1,
          unread: 1,
        },
      ],
      config: { presets: [], models: [], commands: [], hosts: {} },
      hosts: [],
    });
    expect(marks(next)).toContain("w1");
  });

  it("keeps a finished mark across a reconnect", () => {
    const sock = boot([settled(1)], { others: ["w2"] });
    sock.receive({ type: "workspace_seen", workspaceId: "w2" });
    sock.receive(newMessage("w2", "n1"));
    sock.receive({ type: "agent_busy", workspaceId: "w2", agentId: "a1" });
    sock.receive({ type: "agent_idle", workspaceId: "w2", agentId: "a1" });
    openSocket(reconnect(sock), [AGENT], ["w2"]);
    expect(row("w2").querySelector(".task-status")!.className).toContain("done");
  });

  it("reads nothing from a page left untouched for minutes", () => {
    boot([settled(1)]);
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    // The fake server never answers the liveness probe: talk to the socket
    // the app has now.
    const sock = FakeSocket.instances.at(-1)!;
    if (sock.readyState !== FakeSocket.OPEN) openSocket(sock, [AGENT]);
    sock.sent = [];
    sock.receive(newMessage("w1", "n1"));
    expect(marks(sock)).toEqual([]);
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(marks(sock)).toEqual(["w1"]);
  });

  it("drops a session's finished mark once another device has shown it", () => {
    const sock = boot([settled(1)], { others: ["w2", "w3"] });
    sock.receive(newMessage("w2", "n1"));
    for (const w of ["w2", "w3"]) {
      sock.receive({ type: "agent_busy", workspaceId: w, agentId: "a1" });
      sock.receive({ type: "agent_idle", workspaceId: w, agentId: "a1" });
    }
    expect(row("w2").querySelector(".task-status")!.className).toContain("done");
    // Nothing of w3 unread: a device was showing it as it ended.
    expect(row("w3").querySelector(".task-status")!.className).not.toContain("done");
    sock.receive({ type: "workspace_seen", workspaceId: "w2" });
    expect(row("w2").querySelector(".task-status")!.className).not.toContain("done");
  });

  it("grows message and agent context occupancy live on agent_context frames", () => {
    const sock = boot([settled(1), live]);
    expect(document.querySelector("#msg-live .ctx-chip")).toBeNull();

    sock.receive({
      type: "agent_context",
      workspaceId: "w1",
      agentId: "a1",
      messageId: "live",
      context: { tokens: 120_000, window: 1_000_000 },
    });
    expect(document.querySelector("#msg-live .ctx-chip")!.textContent).toContain(
      "ctx 120k / 1M · 12%",
    );

    // Subsequent stream deltas preserve the live context; the next step grows it.
    sock.receive(delta(" more"));
    frame();
    sock.receive({
      type: "agent_context",
      workspaceId: "w1",
      agentId: "a1",
      messageId: "live",
      context: { tokens: 250_000, window: 1_000_000 },
    });
    expect(document.querySelector("#msg-live .ctx-chip")!.textContent).toContain(
      "ctx 250k / 1M · 25%",
    );

    // AgentPopover reflects the same live context figure immediately.
    fireEvent.click(document.querySelector(".agents-chip")!);
    expect(document.querySelector(".agent-popover .ctx-chip")!.textContent).toContain(
      "ctx 250k / 1M · 25%",
    );
  });

  it("reads nothing after reloading itself for a new build until someone touches the page", () => {
    sessionStorage.setItem(AUTO_RELOAD, "1");
    const sock = boot([settled(1)]);
    expect(marks(sock)).toEqual([]);
    act(() => {
      window.dispatchEvent(new Event("keydown"));
    });
    expect(marks(sock)).toEqual(["w1"]);
  });
});

it("groups the compact Bloom session below the title and moves the project actions to the right", () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const sock = boot([]);
    const session = () => screen.getByLabelText("Session agents & background tasks");
    expect(document.querySelector(".panel-header-top + .workspace-info-bar > .agents-chip")).toBe(
      session(),
    );
    expect(session().getAttribute("data-connected")).toBe("true");
    expect(session().querySelector(".agent-status-dot,.agents-chip-label")).toBeNull();
    expect(session().querySelector("[hidden]")?.textContent).toContain("online");
    expect(session().querySelector(".ui-project")?.textContent).toBe("p");
    const project = {
      id: "p1",
      name: "Design",
      root: "/tmp",
      leadWorkspaceId: "w1",
      createdAt: 1,
      objectives: [],
    };
    const ws = {
      id: "w1",
      name: "Long running conversation",
      cwd: "/tmp",
      hostId: "local",
      project: "Design",
      projectLink: { projectId: "p1", role: "lead" },
      createdAt: 0,
      messages: [],
      git: { branch: "fix/refactor", dirty: 21, ahead: 11, behind: 10 },
      pr: {
        number: 9876,
        title: "Review",
        url: "https://example.com/9876",
        state: "open",
        draft: false,
        checks: "success",
      },
      agents: [
        { ...AGENT, busy: true },
        { ...AGENT, id: "b", name: "Isla", state: "waiting", wake: { at: 3000, reason: "review" } },
        { ...AGENT, id: "c", name: "Sam" },
        { ...AGENT, id: "d", name: "Bob" },
      ],
    };
    sock.receive({
      type: "init",
      workspaces: [ws],
      projects: [project],
      config: { presets: [], models: [], commands: [], hosts: {} },
      hosts: [],
    });
    const rail = document.querySelector(".panel-header-top > .header-rail")!;
    expect(
      Array.from(rail.querySelectorAll("button"), (b) => b.getAttribute("aria-label")),
    ).toEqual(["Objectives of Design", "Files", "Changes"]);
    expect(document.querySelector(".workspace-info-bar .header-rail")).toBeNull();
    expect(document.querySelector(".workspace-info-bar .ws-branch-name")?.textContent).toContain(
      "fix/refactor",
    );
    expect(rail.previousElementSibling?.classList.contains("panel-title")).toBe(true);
    const info = document.querySelector(".panel-header-top + .workspace-info-bar")!;
    expect(info.querySelector(".agents-chip + .ws-info-branch")).toBeTruthy();
    expect(Array.from(info.querySelectorAll(".git-badge"), (el) => el.textContent)).toEqual([
      "●21",
      "↑11",
      "↓10",
    ]);
    expect(info.querySelector(".pr-card .pr-number")?.textContent).toBe("#9876");
    expect(document.querySelector(".panel-title .ui-project")?.textContent).toContain("Design");
    expect(session().querySelectorAll(".agent-avatar")).toHaveLength(3);
    expect(session().querySelector(".agents-more")?.textContent).toBe("+1");
    expect(session().querySelector(".agents-chip-count")?.textContent).toBe("1");
    expect(session().querySelector(".agents-chip-label")?.textContent).toContain(
      "1 working · 1 waiting",
    );
    expect(info.hasAttribute("data-short-branch")).toBe(false);
    sock.receive({
      type: "workspace_updated",
      workspace: { ...ws, git: { ...ws.git, branch: "main" } },
    });
    expect(info.hasAttribute("data-short-branch")).toBe(true);
    expect(info.querySelector(".agents-chip + .ws-info-branch .ws-branch-name")?.textContent).toBe(
      "main",
    );
    sock.receive({
      type: "workspace_updated",
      workspace: { ...ws, git: { ...ws.git, branch: "feature" } },
    });
    expect(info.hasAttribute("data-short-branch")).toBe(true);
    expect(info.querySelector(".ws-branch-name")?.textContent).toBe("feature");
    expect(info.querySelector(".ws-branch-name + .git-dirty")?.textContent).toBe("●21");
    expect(session().querySelector(".bloom-activity")).toBeNull();
    const avatars = session().querySelectorAll(".agents-chip-avatars .bloom-sprite");
    expect(avatars).toHaveLength(3);
    expect(avatars[1].getAttribute("data-current")).toBe("Waiting");
    fireEvent.click(avatars[0]);
    expect(session().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".agent-popover")).toBeTruthy();
    sock.drop();
    expect(session().getAttribute("data-connected")).toBe("false");
    expect(session().querySelector("#ui-session-state")?.textContent).toContain("offline");
    expect(session().querySelector(".bloom-activity")).toBeNull();
    expect(bloomCss).toMatch(
      /\.ui-presence\[data-connected="false"\][^{]+\{[^}]*filter: grayscale\(1\)/,
    );
    expect(bloomCss).toContain("--session-height: 32px");
    expect(bloomCss).toMatch(/\.header-rail \.rail-btn \{[^}]*flex: none;[^}]*width: 40px/);
    expect(bloomCss).toMatch(/\[data-short-branch\] \.ws-info-branch \{[^}]*flex: none/);
    expect(bloomCss).toMatch(/\.workspace-info-bar \{[^}]*justify-content: flex-end/);
    expect(bloomCss).toMatch(
      /\.agents-chip\.ui-presence \{[^}]*margin-right: auto;[^}]*padding: 0 12px;/,
    );
    expect(css).toMatch(/\.agents-chip-avatars \{[^}]*flex-shrink: 0;/);
    expect(bloomCss).toMatch(/\.ui-presence \.bloom-icon \{[^}]*flex: none;/);
    expect(bloomCss).toMatch(
      /\.agents-chip\.ui-presence \{[^}]*width: fit-content;[^}]*height: var\(--session-height\);[^}]*border-radius: 16px/,
    );
    expect(bloomCss).toMatch(
      /\.header-rail \{[^}]*width: fit-content;[^}]*height: var\(--session-height\);[^}]*border-radius: 16px/,
    );
    expect(bloomCss).toMatch(/\.header-rail \.rail-btn::after \{[^}]*inset: -4px 0/);
    expect(bloomCss).toMatch(
      /@media \(max-width: 380px\) \{\s*\.agents-chip\.ui-presence \{\s*padding-inline: 8px;\s*gap: 2px;/,
    );
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});
it("keeps Bloom status, sheets, viewport motion, model selection and sending on real workspace actions", async () => {
  const viewport = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot([{ ...settled(1), context: { tokens: 32, window: 128 }, effort: "high" }], {
      agents: [{ ...AGENT, context: { tokens: 8, window: 32 } }],
    });
    const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    expect(find(".ui-presence").textContent).toContain("online");
    expect(find(".bloom-meter").style.getPropertyValue("--ctx")).toBe("25%");
    expect(find(".bloom-meter .message-model").title).toBe(AGENT.model);
    expect(find(".bloom-meter .bloom-usage").textContent).toContain("32 / 128 25%");
    expect(document.querySelector(".ctx-chip,.ctx-bar")).toBeNull();
    expect(find(".message-status").textContent).toContain("effort high");
    expect(
      find(".message-header .message-status").compareDocumentPosition(find(".message-content")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(find(".agents-chip .agent-avatar")).toBeTruthy();
    expect(composer().placeholder).toBe("Message Alice");
    expect(find(".header-rail .bloom-icon")).toBeTruthy();
    expect(find(".panel-header-top > .header-rail")).toBeTruthy();
    expect(document.querySelector(".workspace-info-bar .header-rail")).toBeNull();
    socket.receive({
      type: "system_status",
      cpuUsage: 34,
      memTotal: 8589934592,
      memUsed: 4294967296,
      quota: [
        { label: "QA", sevenDay: { utilization: 0.37, resetsAt: 1800000000 } },
        { label: "Studio", fiveHour: { utilization: 0.25, resetsAt: 1800000000 } },
      ],
    });
    expect(find(".sidebar").textContent).toContain("Studio 5h");
    expect(find(".sidebar").textContent).toContain("QA 7d");
    expect(find(".sidebar").textContent).toContain("34%");
    fireEvent.click(find(".mobile-menu-btn"));
    expect(find(".sidebar-open .ui-brand")).toBe(screen.getByLabelText("Bloom appearance"));
    expect(document.querySelector(".panel-header .bloom-tools, .sidebar .rail-btn")).toBeNull();
    fireEvent.click(screen.getByLabelText("Bloom appearance"));
    expect(find(".ui-sheet")).toBeTruthy();
    fireEvent.click(screen.getByText("Done"));
    fireEvent.click(screen.getByTitle("Close workspaces"));
    expect(document.querySelector(".input-row .agent-avatar")).toBeNull();
    fireEvent.click(find(".agents-chip"));
    expect(find(".agent-popover .ui-handle")).toBeTruthy();
    expect(find(".agent-popover .bloom-meter .bloom-usage").textContent).toContain("8 / 32 25%");
    expect(document.querySelector(".agent-popover .ctx-chip")).toBeNull();
    fireEvent.click(find(".ui-handle button"));
    const animate = vi.fn();
    find(".input-row").animate = animate;
    const idle = composer();
    expect(find(".messages > .ui-clearance")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write message" }));
    expect(composer()).toBe(idle);
    expect(document.activeElement).toBe(idle);
    const attach = find(".btn-attach");
    expect(
      fireEvent(
        attach,
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      ),
    ).toBe(false);
    const pick = vi.spyOn(find('input[type="file"]'), "click");
    fireEvent.click(attach);
    expect(pick).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(idle);
    expect(document.querySelector(".ui-idle,.ui-clearance")).toBeNull();
    expect(screen.queryByRole("button", { name: "Write message" })).toBeNull();
    viewport.height = innerHeight - 265;
    act(() => {
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(animate).toHaveBeenCalledOnce();
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe(
      viewport.height + "px",
    );
    viewport.height = innerHeight;
    act(() => {
      viewport.dispatchEvent(new Event("resize"));
    });
    fireEvent.change(composer(), { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(find(".btn-primary-slot"));
      await Promise.resolve();
    });
    expect(animate).toHaveBeenCalledTimes(2);
    expect(composer().value).toBe("");
    expect(document.activeElement).not.toBe(composer());
    expect(find(".ui-idle .ui-write")).toBeTruthy();
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("floats only when empty and unfocused, following the selected agent, files, quotes and failed sends", async () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fab");
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot([settled(1)], {
      agents: [AGENT, { ...AGENT, id: "b", name: "Bob", isDefault: false }],
    });
    const idle = () => !!document.querySelector(".ui-idle .ui-write:enabled");
    const el = composer();
    expect(idle()).toBe(true);
    act(() => el.focus());
    expect(idle()).toBe(false);
    act(() => el.blur());
    expect(idle()).toBe(true);
    attachImage("fab.png");
    expect(idle()).toBe(false);
    fireEvent.click(document.querySelector(".image-preview-remove")!);
    expect(idle()).toBe(true);
    fireEvent.click(document.querySelector(".btn-quote")!);
    expect(idle()).toBe(false);
    fireEvent.click(document.querySelector(".quote-bar-close")!);
    expect(idle()).toBe(true);
    socket.receive({
      type: "commands_update",
      commands: [{ name: "help", description: "View commands" }],
    });
    fireEvent.click(document.querySelector(".ui-write")!);
    fireEvent.change(el, { target: { value: "/h" } });
    expect(screen.getByText("/help")).toBeTruthy();
    fireEvent.keyDown(el, { key: "Tab" });
    expect(el.value).toBe("/help ");
    fireEvent.change(el, { target: { value: "@B" } });
    fireEvent.keyDown(el, { key: "Enter" });
    expect(el.value).toBe("@Bob ");
    expect(el.placeholder).toBe("Message Bob");
    act(() => el.blur());
    expect(idle()).toBe(false);
    socket.drop();
    fireEvent.click(document.querySelector(".btn-primary-slot")!);
    await act(async () => {});
    expect(idle()).toBe(false);
    expect(el.value).toBe("@Bob ");
    fireEvent.change(el, { target: { value: "" } });
    expect(idle()).toBe(true);
    act(() => updateAppearance({ theme: "one-dark" }));
    expect(document.querySelector(".ui-write,.ui-idle,.ui-clearance")).toBeNull();
    expect(composer().tabIndex).toBe(0);
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("splits stop and stop all off the idle button and leaves the draft closed until writing", () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot([], {
      agents: [AGENT, { ...AGENT, id: "b", name: "Bob", isDefault: false }],
    });
    const busy = (agentId: string, on: boolean) =>
      socket.receive({ type: on ? "agent_busy" : "agent_idle", workspaceId: "w1", agentId });
    const buttons = () => document.querySelectorAll(".ui-idle .btn-abort");
    expect(buttons()).toHaveLength(0);
    busy("a1", true);
    expect(buttons()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stop Alice" }));
    busy("b", true);
    expect(buttons()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Write message" }));
    expect(document.querySelector(".panel-header .btn-abort")).toBeNull();
    expect(document.querySelectorAll(".input-area > .ui-interrupts .btn-abort")).toHaveLength(2);
    expect(
      fireEvent.pointerDown(screen.getByRole("button", { name: "Stop all" }), { button: 0 }),
    ).toBe(false);
    expect(document.activeElement).toBe(composer());
    expect(document.querySelector(".input-row .btn-abort")).toBeNull();
    fireEvent.blur(composer(), { relatedTarget: document.querySelector(".btn-attach") });
    expect(buttons()).toHaveLength(2);
    act(() => composer().blur());
    fireEvent.click(screen.getByRole("button", { name: "Write message" }));
    fireEvent.pointerDown(scroller());
    expect(buttons()).toHaveLength(2);
    busy("b", true);
    expect(buttons()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Write message" }));
    fireEvent.change(composer(), { target: { value: "saved" } });
    act(() => composer().blur());
    expect(buttons()).toHaveLength(0);
    fireEvent.change(composer(), { target: { value: "" } });
    expect(buttons()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Stop all" }));
    expect(socket.frames().filter((f) => f.type === "interrupt")).toEqual([
      { type: "interrupt", workspaceId: "w1", agentId: "a1" },
      { type: "interrupt", workspaceId: "w1" },
    ]);
    busy("a1", false);
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].classList.contains("btn-abort-others")).toBe(true);
    busy("b", false);
    expect(buttons()).toHaveLength(0);
    expect(document.activeElement).not.toBe(composer());
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it.each([0, 40])(
  "keeps Bloom scroll intent while typing during a stream (%i px from end)",
  (gap) => {
    const viewport = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 });
    vi.stubGlobal("visualViewport", viewport);
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), { matches: query.includes("768px") }),
    );
    const stop = startAppearance();
    try {
      updateAppearance({ theme: "bloom" });
      const sock = boot([settled(1), live], { agents: [{ ...AGENT, busy: true }] });
      const el = scroller();
      const idle = () => !!el.querySelector(".ui-clearance");
      let body = 1800,
        top = 1280 - gap;
      const max = () => el.scrollHeight - el.clientHeight;
      Object.defineProperties(el, {
        scrollHeight: { get: () => body + (idle() ? 80 : 8) },
        clientHeight: {
          get: () =>
            600 -
            (idle() ? 0 : 94) -
            (document.documentElement.style.getPropertyValue("--app-height")
              ? innerHeight - viewport.height
              : 0),
        },
        scrollTop: { get: () => top, set: (y: number) => (top = Math.min(y, max())) },
      });
      const initial = top;
      fireEvent.scroll(el);
      fireEvent.click(screen.getByLabelText("Write message"));
      expect(idle()).toBe(false);
      expect(top).toBe(gap ? initial : max());
      const keyboard = (size: number) => {
        viewport.height = innerHeight - size;
        act(() => {
          viewport.dispatchEvent(new Event("resize"));
        });
      };
      keyboard(180);
      expect(document.querySelector(".app[data-keyboard-open]")).toBeTruthy();
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      keyboard(285);
      body += 46;
      frame();
      expect(top).toBe(gap ? initial : max());
      body += 42;
      sock.receive(delta("more text"));
      frame();
      expect(top).toBe(gap ? initial : max());
      keyboard(0);
      expect(document.querySelector(".app[data-keyboard-open]")).toBeNull();
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      top -= 65;
      const read = top;
      fireEvent.scroll(el);
      frame();
      expect(top).toBe(read);
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  },
);
it("uses the Bloom search shape for the composer and removes its inset above the keyboard", () => {
  expect(bloomCss).toMatch(
    /\.input-row \{[^}]*--composer-radius: 28px;[^}]*border-radius: var\(--composer-radius\);[^}]*min-height: 56px;/,
  );
  expect(bloomCss).toMatch(/\.input-row:focus-within \{[^}]*inset 0 0 0 2px var\(--accent\)/);
  expect(bloomCss).not.toContain("20px 20px 28px 28px");
  expect(bloomCss).toMatch(
    /\.app\[data-keyboard-open\] \.input-area:not\(\.ui-idle\) \{[^}]*padding-bottom: 0/,
  );
});
it("keeps Send and Queue inset by 6px on the same curve as the composer", () => {
  expect(bloomCss).toContain("--composer-inset: 6px;");
  expect(bloomCss).toContain(
    "--send-radius: calc(var(--composer-radius) - var(--composer-inset));",
  );
  expect(bloomCss).toMatch(
    /\.input-row \{[^}]*border: 1px solid transparent;[^}]*padding: calc\(var\(--composer-inset\) - 1px\);/,
  );
  expect(bloomCss).toMatch(
    /\.input-row \.btn-primary-slot:disabled \{[^}]*border-radius: var\(--send-radius\);[^}]*corner-shape: var\(--surface-curve\);[^}]*width: calc\(2 \* var\(--send-radius\)\);[^}]*height: calc\(2 \* var\(--send-radius\)\);/,
  );
});
it("preserves scroll intent across the floating inset and keyboard with reduced motion", () => {
  const viewport = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("768px") || query.includes("reduced-motion"),
    }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    boot([settled(1)]);
    const animate = vi.fn();
    document.querySelector<HTMLElement>(".input-row")!.animate = animate;
    const geo = { top: 110, height: 1000, client: 500 };
    fakeGeometry(scroller(), geo);
    fireEvent.click(document.querySelector(".ui-write")!);
    const resize = (height: number) => {
      viewport.height = height;
      act(() => {
        viewport.dispatchEvent(new Event("resize"));
      });
      frame();
      frame();
    };
    resize(innerHeight - 260);
    expect(geo.top).toBe(110);
    expect(animate).not.toHaveBeenCalled();
    geo.top = 500;
    resize(innerHeight);
    expect(geo.top).toBe(500);
    act(() => composer().blur());
    expect(document.querySelector(".messages > .ui-clearance")).toBeTruthy();
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("opens the Bloom drawer from the bottom of a streaming reply", () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot([settled(1), live]);
    const chat = scroller();
    fakeGeometry(chat, { top: 400, height: 900, client: 500 });
    fireEvent.scroll(chat);
    const side = document.querySelector<HTMLElement>(".sidebar")!;
    Object.defineProperty(side, "offsetWidth", { value: 300 });
    const point = (clientX: number, clientY = 430) => ({ clientX, clientY, identifier: 1 });
    fireEvent.touchStart(chat, { touches: [point(90)] });
    fireEvent.touchMove(chat, { touches: [point(104, 441)] });
    socket.receive(delta("still generating"));
    frame();
    fireEvent.touchMove(chat, { touches: [point(220, 446)] });
    fireEvent.touchMove(chat, { touches: [point(282, 449)] });
    fireEvent.touchEnd(chat, { touches: [] });
    expect(side.classList.contains("sidebar-open")).toBe(true);
    expect(chat.textContent).toContain("still generating");
    expect(chat.scrollTop).toBeGreaterThanOrEqual(400);
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("loads Bloom sent search on demand and returns to the selected message with the same draft", async () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("768px") || query.includes("reduce"),
    }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot(
      [
        {
          id: "mine",
          kind: "user",
          agentId: null,
          content: "First question",
          timestamp: 1,
          status: "done",
        },
        settled(2),
        live,
      ],
      { hasMore: true },
    );
    const editor = composer();
    fireEvent.click(document.querySelector(".ui-write")!);
    fireEvent.change(editor, { target: { value: "still composing" } });
    act(() => editor.blur());
    const body = document.querySelector("#msg-mine .message-body")!;
    fakeGeometry(scroller(), { top: 1900, height: 2500, client: 600 });
    fireEvent.scroll(scroller());
    Object.defineProperty(scroller(), "clientWidth", { value: 360 });
    const point = (clientX: number) => ({ clientX, clientY: 200, identifier: 1 });
    fireEvent.touchStart(body, { touches: [point(290)] });
    fireEvent.touchMove(body, { touches: [point(80)] });
    fireEvent.touchEnd(body, { touches: [] });
    await act(async () => vi.dynamicImportSettled());
    expect(scroller().hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByLabelText("Search my messages"));
    fireEvent.change(screen.getByLabelText("Filter my messages"), {
      target: { value: "question" },
    });
    socket.receive(delta("progress"));
    frame();
    expect(document.querySelectorAll(".sent-card")).toHaveLength(1);
    const card = document.querySelector(".sent-card")!;
    const chat = scroller();
    const geo = { top: 1900, height: 2500, client: 600 };
    fakeGeometry(chat, geo);
    fireEvent.scroll(chat);
    vi.spyOn(chat, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 80, 360, 600));
    let earlierHeight = 0;
    vi.spyOn(body, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(62, 890 + earlierHeight - geo.top, 276, 86),
    );
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(16, 274, 328, 92));
    fireEvent.wheel(document.querySelector(".sent-list")!, { deltaY: -150 });
    expect(socket.frames().some((f) => f.type === "load_messages" && f.before === 1)).toBe(true);
    scrollIntoView.mockClear();
    fireEvent.click(card);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(document.querySelector(".sent-view")).toBeNull();
    expect(scroller().hasAttribute("inert")).toBe(false);
    expect(body.getBoundingClientRect().top).toBe(274);
    expect(geo.top).toBe(616);
    earlierHeight = 420;
    geo.height += earlierHeight;
    socket.receive({
      type: "workspace_messages",
      workspaceId: "w1",
      before: 1,
      hasMore: false,
      messages: [{ ...settled(0), timestamp: 0 }],
    });
    expect(body.getBoundingClientRect().top).toBe(274);
    geo.height += 120;
    socket.receive(delta("continued"));
    frame();
    expect(body.getBoundingClientRect().top).toBe(274);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(composer()).toBe(editor);
    expect(editor.value).toBe("still composing");
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("keeps live IME edits, attachments and quotes per Bloom session and routes both stop actions", () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ime");
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const socket = boot([settled(1)], {
      agents: [
        { ...AGENT, busy: true },
        { ...AGENT, id: "b", name: "Bob", isDefault: false, busy: true },
      ],
      others: ["w2"],
    });
    const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    const switchTo = (name: string) => {
      fireEvent.click(find(".mobile-menu-btn"));
      selectWorkspace(name);
    };
    fireEvent.click(find(".btn-quote"));
    attachImage("ime.png");
    fireEvent.change(composer(), { target: { value: "@" } });
    expect(document.querySelectorAll(".mention-popup .mention-item")).toHaveLength(2);
    expect(find(".quote-bar").parentElement).toBe(find(".image-preview-strip").parentElement);
    expect(find(".input-area").lastElementChild).toBe(find(".input-row"));
    fireEvent.change(composer(), { target: { value: "@Ali" } });
    fireEvent.compositionStart(composer());
    composer().value = "第一份";
    fireEvent.compositionEnd(composer());
    expect(document.querySelector(".mention-popup")).toBeNull();
    switchTo("w2");
    expect(composer().value).toBe("");
    expect(document.querySelector(".quote-bar")).toBeNull();
    fireEvent.compositionStart(composer());
    composer().value = "第二份";
    switchTo("w");
    expect(composer().value).toBe("第一份");
    expect(screen.getByAltText("ime.png")).toBeTruthy();
    expect(find(".quote-bar-preview").textContent).toBe("done 1");
    switchTo("w2");
    expect(composer().value).toBe("第二份");
    expect(find(".btn-primary-slot svg")).toBeTruthy();
    expect(find(".btn-attach svg")).toBeTruthy();
    expect(find(".btn-abort-others svg path")).toBeTruthy();
    fireEvent.click(find(".btn-abort:not(.btn-abort-others) svg"));
    fireEvent.click(find(".btn-abort-others svg"));
    expect(socket.frames().filter((f) => f.type === "interrupt")).toEqual([
      { type: "interrupt", workspaceId: "w2", agentId: "a1" },
      { type: "interrupt", workspaceId: "w2" },
    ]);
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("shows the live tool on the same agent in chat, header, and both inspector views", () => {
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    boot([settled(1), { ...live, events: settled(2).events }], {
      agents: [
        { ...AGENT, busy: true, activity: "Bash" },
        { ...AGENT, id: "b", name: "Isla", state: "waiting" },
      ],
    });
    fireEvent.click(find(".agents-chip"));
    for (const selector of [".agents-chip", ".ap-tabs", ".ap-body"]) {
      const avatars = find(selector).querySelectorAll<HTMLElement>(".bloom-sprite");
      expect(Array.from(avatars, (a) => a.dataset.current)).toEqual(["Reading", "Waiting"]);
    }
    expect(find("#msg-live .bloom-sprite").getAttribute("data-current")).toBe("Reading");
    expect(find("#msg-s1 .bloom-sprite").getAttribute("data-current")).toBe("Idle");
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("keeps a single Bloom meter at the start of each assistant message through streaming, completion and history", () => {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("768px") }),
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom", size: 18 });
    const model = "gpt-6.3-astra-very-long-model-version-for-an-agent";
    const socket = boot([
      { ...settled(1), model: "history", context: { tokens: 2, window: 10 } },
      { ...live, model, effort: "xhigh", fast: true },
    ]);
    const msg = document.querySelector("#msg-live")!;
    const slot = msg.querySelector(".message-header .ui-message-action")!;
    expect(msg.querySelector('.message-gutter .bloom-sprite[data-current="Working"]')).toBeTruthy();
    expect(slot.querySelector(".bloom-activity")).toBeNull();
    const meter = msg.querySelector(".message-header .bloom-meter")!;
    expect(meter.querySelector(".message-model")?.getAttribute("title")).toBe(model);
    expect(meter.querySelector(".bloom-usage")).toBeNull();
    expect(msg.querySelector(".message-header .fast-chip")?.textContent).toContain("fast");
    expect(msg.querySelector(".message-header .status-chip")?.textContent).toContain("xhigh");
    const ids = { workspaceId: "w1", agentId: "a1", messageId: "live" };
    socket.receive({ ...ids, type: "agent_context", context: { tokens: 4, window: 10 } });
    socket.receive(delta("alpha "));
    frame();
    expect(meter.textContent).toContain("40%");
    socket.receive(delta("beta"));
    frame();
    expect(msg.querySelector(".message-content")?.textContent).toContain("alpha beta");
    expect(msg.querySelector(".bloom-meter")).toBe(meter);
    socket.receive({
      ...ids,
      type: "message_done",
      status: "done",
      content: "alpha beta",
      context: { tokens: 5, window: 10 },
    });
    expect(msg.querySelector(".bloom-meter")).toBe(meter);
    expect(meter.textContent).toContain("50%");
    expect(slot.querySelector(".bloom-activity")).toBeNull();
    expect(slot.querySelector(".btn-quote")).toBeTruthy();
    expect(msg.querySelector('.message-gutter .bloom-sprite[data-current="Idle"]')).toBeTruthy();
    expect(slot.parentElement?.className).toBe("message-header");
    expect(document.querySelector("#msg-s1 .message-header .bloom-usage")?.textContent).toContain(
      "20%",
    );
    expect(document.querySelectorAll(".message-body > .message-status")).toHaveLength(0);
    expect(msg.querySelectorAll(".bloom-meter")).toHaveLength(1);
    fireEvent.click(msg.querySelector(".btn-quote")!);
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("alpha beta");
    fireEvent.click(msg.querySelector(".message-avatar-btn")!);
    expect(document.querySelector(".agent-popover")).toBeTruthy();
  } finally {
    act(() => updateAppearance({ theme: "one-dark", size: undefined }));
    stop();
  }
});

describe("member conversations", () => {
  const bob = { ...AGENT, id: "b", name: "Bob", isDefault: false };
  const agents = [AGENT, bob];
  const mine = (n: number, content: string): Message => ({
    ...settled(n),
    kind: "user",
    agentId: null,
    content,
    events: [],
  });
  const choose = (name: string) => {
    fireEvent.click(document.querySelector(".agents-chip")!);
    const tab = [...document.querySelectorAll(".ap-tab")].find(
      (el) => (el.querySelector(".clip")?.textContent ?? "All") === name,
    );
    fireEvent.click(tab!);
    fireEvent.click(document.querySelector(".agent-popover-scrim")!);
  };
  function bloomPhone() {
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), {
        matches: query.includes("768px") || query.includes("reduce"),
      }),
    );
    const stop = startAppearance();
    updateAppearance({ theme: "bloom" });
    return () => {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    };
  }
  it.each(["mouse", "keyboard"])(
    "inserts a mention before a draft with %s without replacing later text or mentions",
    (method) => {
      boot([], { agents });
      const el = composer();
      fireEvent.change(el, {
        target: { value: "@Bohello @Alice\nnext", selectionStart: 3, selectionEnd: 3 },
      });
      if (method === "mouse") fireEvent.mouseDown(document.querySelector(".mention-item")!);
      else fireEvent.keyDown(el, { key: "Tab" });
      expect(el.value).toBe("@Bob hello @Alice\nnext");
      expect([el.selectionStart, el.selectionEnd]).toEqual([5, 5]);
      expect(localStorage.getItem("agent-team.draft.w1")).toBe(el.value);
    },
  );
  it("filters replies and addressed questions in the conversation and sent search, with a workspace-local All switch", async () => {
    const stop = bloomPhone();
    try {
      const sock = boot(
        [
          settled(1),
          mine(2, "@Bob first"),
          mine(3, "@Bobby first"),
          mine(4, "@Alice first @Bob"),
          mine(5, "untargeted"),
          mine(6, "hey @b second"),
          { ...mine(7, "@Bob first"), from: { workspaceId: "w2", name: "Lead", role: "lead" } },
          { ...settled(8), agentId: "b" },
          live,
        ],
        { agents, others: ["w2"] },
      );
      expect(document.querySelector(".sidebar")?.hasAttribute("inert")).toBe(true);
      fireEvent.click(document.querySelector("#msg-s1 .btn-quote")!);
      fireEvent.change(composer(), { target: { value: "draft" } });
      choose("Bob");
      const ids = () => [...scroller().querySelectorAll('[id^="msg-"]')].map((el) => el.id);
      expect(ids()).toEqual(["msg-s2", "msg-s6", "msg-s8"]);
      sock.receive(delta("from Alice"));
      frame();
      expect(scroller().textContent).not.toContain("from Alice");
      expect(document.querySelector(".ui-auto-mention")?.textContent).toBe("@Bob");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
      expect(composer().value).toBe("draft");
      fireEvent.click(document.querySelector(".sent-entry")!);
      await act(async () => vi.dynamicImportSettled());
      expect(document.querySelectorAll(".sent-card")).toHaveLength(2);
      fireEvent.click(screen.getByLabelText("Search my messages"));
      fireEvent.change(screen.getByLabelText("Filter my messages"), { target: { value: "first" } });
      expect(document.querySelectorAll(".sent-card")).toHaveLength(1);
      fireEvent.click(document.querySelector(".sent-card")!);
      act(() => {
        vi.advanceTimersByTime(350);
      });
      selectWorkspace("w2");
      expect(document.querySelector("#ui-session-state")?.textContent).not.toContain("@Bob");
      selectWorkspace("w");
      expect(ids()).toEqual(["msg-s2", "msg-s6", "msg-s8"]);
      fireEvent.click(document.querySelector(".agents-chip")!);
      expect(document.querySelector('.ap-tab[aria-selected="true"] .clip')?.textContent).toBe(
        "Bob",
      );
      fireEvent.click(document.querySelector(".agent-popover-scrim")!);
      choose("All");
      expect(ids()).toContain("msg-s1");
      expect(scroller().textContent).toContain("from Alice");
      expect(document.querySelector(".ui-auto-mention")).toBeNull();
      expect(composer().value).toBe("draft");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
    } finally {
      stop();
    }
  });
  it.each(["Bob", "Bob Smith"])(
    "addresses the selected %s unambiguously from each composer entry",
    async (name) => {
      const stop = bloomPhone();
      try {
        const sock = boot([mine(1, "@Bob first"), mine(2, "@b2 second")], {
          agents: [bob, { ...bob, id: "b2", name }],
        });
        fireEvent.click(document.querySelector(".agents-chip")!);
        fireEvent.click(document.querySelectorAll(".ap-tab")[2]);
        fireEvent.click(document.querySelector(".agent-popover-scrim")!);
        fireEvent.change(composer(), { target: { value: "go" } });
        fireEvent.keyDown(composer(), { key: "Enter" });
        await act(async () => {});
        expect(sock.frames().find((f) => f.type === "send_message")?.content).toBe("@b2 go");
        expect(scroller().querySelector("#msg-s1")).toBeNull();
        expect(scroller().querySelector("#msg-s2")).toBeTruthy();
        fireEvent.change(composer(), { target: { value: "@b2 again" } });
        fireEvent.click(document.querySelector(".agents-chip")!);
        fireEvent.click(document.querySelector(".ap-compose")!);
        expect(composer().value).toBe("@b2 again");
        fireEvent.change(composer(), { target: { value: "@B" } });
        fireEvent.mouseDown(document.querySelectorAll(".mention-item")[1]);
        expect(composer().value).toBe("@b2 ");
      } finally {
        stop();
      }
    },
  );
  it.each(["member", "sent"])("keeps replies unread while hidden by the %s view", async (view) => {
    const stop = bloomPhone();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const sock = boot([mine(1, "@Bob hi")], { agents });
      if (view === "member") choose("Bob");
      else {
        fireEvent.click(document.querySelector(".sent-entry")!);
        await act(async () => vi.dynamicImportSettled());
      }
      sock.sent = [];
      sock.receive({ type: "new_message", workspaceId: "w1", message: settled(2) });
      const marks = () => sock.frames().filter((f) => f.type === "mark_seen");
      expect(marks()).toHaveLength(0);
      if (view === "member") choose("All");
      else {
        fireEvent.click(document.querySelector(".sent-card")!);
        act(() => {
          vi.advanceTimersByTime(500);
        });
      }
      expect(marks()).toHaveLength(1);
    } finally {
      stop();
    }
  });
  it("materializes the recipient without overwriting a newer draft in another tab", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const stop = bloomPhone();
    const db = mockOutbox();
    try {
      const first = boot([settled(1)], { agents, sendAck: true });
      await act(async () => {});
      choose("Bob");
      fireEvent.click(document.querySelector(".ui-write")!);
      fireEvent.change(composer(), { target: { value: "original" } });
      localStorage.setItem("agent-team.draft.w1", "newer");
      fireEvent.keyDown(composer(), { key: "Enter" });
      const sent = () => first.frames().find((f) => f.type === "send_message");
      await act(async () => {
        await vi.waitFor(() => expect(sent()?.clientId).toBeTruthy(), { interval: 10 });
      });
      first.receive({ type: "send_ack", workspaceId: "w1", clientId: sent()?.clientId, ok: true });
      await act(async () => {});
      expect(localStorage.getItem("agent-team.draft.w1")).toBe("newer");
    } finally {
      db.close();
      stop();
    }
  });
  it("restores the pending hosted recipient and request ID after a rejected send", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const stop = bloomPhone();
    const db = mockOutbox();
    try {
      const submit = async (socket: FakeSocket) => {
        const messages = (sock: FakeSocket) =>
          sock.frames().filter((f) => f.type === "send_message");
        fireEvent.keyDown(composer(), { key: "Enter" });
        await act(async () => {
          await vi.waitFor(() => expect(messages(socket)).toHaveLength(1), { interval: 10 });
        });
        return messages(socket)[0];
      };
      const first = boot([settled(1)], { agents, sendAck: true });
      await act(async () => {});
      choose("Bob");
      fireEvent.click(document.querySelector(".ui-write")!);
      fireEvent.change(composer(), { target: { value: "continue" } });
      const original = await submit(first);
      expect(original.content).toBe("@Bob continue");
      expect(original.clientId).toBeTruthy();
      first.receive({
        type: "send_ack",
        workspaceId: "w1",
        clientId: original.clientId,
        ok: false,
        error: "Try later",
      });
      await act(async () => {});
      choose("Alice");
      expect(document.querySelector(".ui-auto-mention")).toBeNull();
      expect(document.querySelector(".btn-primary-slot")?.getAttribute("title")).toBe(
        "Send to Bob",
      );
      cleanup();
      const second = boot([settled(1)], { agents, sendAck: true });
      await act(async () => {});
      expect(composer().value).toBe("@Bob continue");
      expect(await submit(second)).toEqual(original);
    } finally {
      db.close();
      stop();
    }
  });
  it("adds one default recipient at send time, respects explicit mentions and falls back if the agent leaves", async () => {
    const stop = bloomPhone();
    try {
      const sock = boot([settled(1)], { agents });
      choose("Bob");
      expect(document.querySelector(".ui-write")?.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(document.querySelector(".ui-write")!);
      expect(composer().value).toBe("");
      const draft = (value: string) => fireEvent.change(composer(), { target: { value } });
      const send = async () => {
        fireEvent.keyDown(composer(), { key: "Enter" });
        await act(async () => {});
      };
      draft("/compact");
      expect(localStorage.getItem("agent-team.draft.w1")).toBe("/compact");
      await send();
      draft("@Alice ping");
      expect(document.querySelector(".ui-auto-mention")).toBeNull();
      await send();
      draft("keep me");
      sock.receive({
        type: "workspace_updated",
        workspace: {
          id: "w1",
          name: "w",
          project: "p",
          hostId: "local",
          cwd: "/tmp",
          createdAt: 1,
          agents: [AGENT],
        },
      });
      expect(scroller().querySelector("#msg-s1")).toBeTruthy();
      expect(composer().value).toBe("keep me");
      await send();
      expect(
        sock
          .frames()
          .filter((f) => f.type === "send_message")
          .map((f) => f.content),
      ).toEqual(["@Bob /compact", "@Alice ping", "keep me"]);
      expect(bloomCss).toMatch(
        /@media \(max-width: 440px\) \{\s*\.input-row:has\(\.ui-auto-mention\) \{[^}]+grid-template-columns: auto minmax\(0, 1fr\) auto;/,
      );
      expect(bloomCss).toMatch(
        /\.ui-auto-mention \{\s*grid-area: 1 \/ 2;[^}]*\}\s*\.chat-input \{\s*grid-area: 2 \/ 2;/,
      );
    } finally {
      stop();
    }
  });
  it.each([false, true])(
    "fills a sparse member page once without a scroll event, then pages manually (some matches: %s)",
    (some) => {
      const stop = bloomPhone();
      try {
        const sock = boot([settled(10), some ? mine(11, "@Bob hello") : settled(11)], {
          agents,
          hasMore: true,
        });
        const asks = () =>
          sock
            .frames()
            .filter((f) => f.type === "load_messages" && f.before != null)
            .map((f) => f.before);
        fakeGeometry(scroller(), { top: 0, height: 500, client: 500 });
        choose("Bob");
        expect(asks()).toEqual([1010]);
        fireEvent.scroll(scroller());
        sock.receive({
          type: "workspace_messages",
          workspaceId: "w1",
          before: 1010,
          hasMore: true,
          messages: [settled(8)],
        });
        frame();
        expect(asks()).toEqual([1010]);
        if (!some) expect(scroller().textContent).toContain("No messages for @Bob");
        fireEvent.click(screen.getByText("Load earlier messages for @Bob"));
        expect(asks()).toEqual([1010, 1008]);
        sock.receive({
          type: "workspace_messages",
          workspaceId: "w1",
          before: 1008,
          hasMore: false,
          messages: [settled(6), mine(7, "@Bob earlier")],
        });
        expect(scroller().querySelector("#msg-s7")).toBeTruthy();
        expect(scroller().querySelector("#msg-s6")).toBeNull();
        expect(screen.queryByText("Load earlier messages for @Bob")).toBeNull();
      } finally {
        stop();
      }
    },
  );
});

describe("message delivery", () => {
  const send = async () => {
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(async () => {});
  };
  const type = (text: string) => fireEvent.change(composer(), { target: { value: text } });
  const messages = (sock: FakeSocket) => sock.frames().filter((f) => f.type === "send_message");
  const remote = (sock: FakeSocket) =>
    sock.receive({
      type: "hosts_update",
      hosts: [{ type: "remote", id: "local", label: "Remote", connected: true }],
    });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps concurrent cloud sends pending on an unscoped error and confirms the other workspace", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([settled(1)], { others: ["w2"] });
    fireEvent.click(document.querySelector(".btn-quote")!);
    type("@Nobody rejected");
    await send();
    selectWorkspace("w2");
    type("accepted");
    await send();
    expect(messages(socket).map((m) => m.workspaceId)).toEqual(["w1", "w2"]);
    socket.receive({ type: "error", message: "Agent not found: Nobody" });
    await act(async () => {});
    expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-busy")).toBe("true");
    socket.receive({
      type: "new_message",
      workspaceId: "w2",
      message: {
        kind: "user",
        agentId: null,
        id: "ok",
        status: "done",
        content: "accepted",
        timestamp: 7000,
      },
    });
    await act(async () => {});
    expect(composer().value).toBe("");
    selectWorkspace("w");
    expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-busy")).toBe("true");
    await act(() => vi.advanceTimersByTimeAsync(20001));
    expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-busy")).toBe("false");
    expect(composer().value).toBe("@Nobody rejected");
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
  });
  it.each([
    "/model",
    "@Alice /effort high",
    "/goal show",
    "/cost",
    "/fast on",
    "/context",
    "/usage",
  ])(
    "confirms quoted local command %s when the server echoes just the original text",
    async (content) => {
      vi.stubEnv("MODE", "cloudflare");
      const socket = boot([settled(1)]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type(content);
      await send();
      expect(messages(socket)[0]).toMatchObject({ content, quote: { messageId: "s1" } });
      const echo = { kind: "user", agentId: null, status: "done", content, timestamp: 8000 };
      socket.receive({
        type: "new_message",
        workspaceId: "w1",
        message: {
          ...echo,
          id: "wrong",
          forwardRef: { messageId: "other", fromAgent: "Alice", preview: "other" },
        },
      });
      await act(async () => {});
      expect(composer().value).toBe(content);
      socket.receive({ type: "new_message", workspaceId: "w1", message: { ...echo, id: "local" } });
      await act(async () => {});
      expect(composer().value).toBe("");
      expect(document.querySelector(".quote-bar")).toBeNull();
    },
  );
  it.each(["/modeling", "/help", "/usage extra", "ordinary message"])(
    "keeps a quoted forwarded cloud message %s without matching metadata",
    async (content) => {
      vi.stubEnv("MODE", "cloudflare");
      const socket = boot([settled(1)]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type(content);
      await send();
      socket.receive({
        type: "new_message",
        workspaceId: "w1",
        message: {
          kind: "user",
          agentId: null,
          id: "wrong",
          status: "done",
          content,
          timestamp: 8000,
        },
      });
      await act(async () => {});
      expect(composer().value).toBe(content);
      expect(document.querySelector(".quote-bar")).toBeTruthy();
    },
  );
  function openDevices(hosts: unknown[], second: string) {
    render(<App />);
    const socket = FakeSocket.instances.at(-1)!;
    const first = { ...portableWorkspace, createdAt: Date.now() };
    act(() => socket.open());
    socket.receive({
      type: "init",
      workspaces: [first, { ...first, id: "w2", name: "w2", hostId: second, portable: false }],
      config: { presets: [], models: [], commands: [], hosts: {} },
      hosts,
    });
    return socket;
  }
  it.each(["one-dark", "bloom"])(
    "tracks CPU and memory of the active conversation on a cloud center in %s",
    (theme) => {
      vi.stubEnv("MODE", "cloudflare");
      vi.stubGlobal("matchMedia", (query: string) =>
        Object.assign(new EventTarget(), { matches: query.includes("768px") }),
      );
      const stop = startAppearance();
      try {
        updateAppearance({ theme });
        const win = { ...desktop(true), metrics: { cpuUsage: 17, memUsed: 3, memTotal: 4 } };
        const linux = {
          ...desktop(true),
          id: "linux",
          metrics: { cpuUsage: 83, memUsed: 1, memTotal: 5 },
        };
        const usage = () =>
          theme === "bloom"
            ? Array.from(
                document.querySelectorAll(".sidebar .usage-ring [stroke-dasharray]"),
                (p) => p.getAttribute("stroke-dasharray")!.split(" ")[0],
              )
            : Array.from(
                document.querySelectorAll<HTMLElement>(".sidebar .status-bar-fill"),
                (bar) => bar.style.width.slice(0, -1),
              );
        const socket = openDevices([linux, win], "linux");
        expect(usage()).toEqual(["17", "75"]);
        selectWorkspace("w2");
        expect(usage()).toEqual(["83", "20"]);
        socket.receive({
          type: "hosts_update",
          hosts: [win, { ...linux, metrics: { cpuUsage: 0, memUsed: 2, memTotal: 5 } }],
        });
        expect(usage()).toEqual(["0", "40"]);
        socket.receive({ type: "hosts_update", hosts: [win, { ...linux, connected: false }] });
        expect(usage()).toEqual([]);
        socket.receive({ type: "hosts_update", hosts: [win] });
        expect(usage()).toEqual([]);
        selectWorkspace("w");
        expect(usage()).toEqual(["17", "75"]);
        socket.drop();
        expect(usage()).toEqual([]);
        act(() => {
          vi.advanceTimersByTime(2100);
        });
        const fresh = FakeSocket.instances.at(-1)!;
        expect(fresh).not.toBe(socket);
        act(() => fresh.open());
        expect(usage()).toEqual([]);
        fresh.receive({ type: "hosts_update", hosts: [win] });
        expect(usage()).toEqual(["17", "75"]);
      } finally {
        act(() => updateAppearance({ theme: "one-dark" }));
        stop();
      }
    },
  );
  it("never substitutes center CPU and memory for a remote conversation", () => {
    const local = { id: "local", type: "local", label: "Center", connected: true };
    const device = { ...desktop(true), accounts: ["QA"], quota: [] };
    const socket = openDevices([local, device], "local");
    socket.receive({ type: "system_status", cpuUsage: 96, memTotal: 8, memUsed: 7, quota: [] });
    const cpu = () => document.querySelector(".sidebar .status-item .status-pct")?.textContent;
    expect(cpu()).toBeUndefined();
    expect(screen.getByLabelText("Account").textContent).toContain("QA");
    socket.receive({
      type: "hosts_update",
      hosts: [local, { ...device, metrics: { cpuUsage: 19, memTotal: 4, memUsed: 1 } }],
    });
    expect(cpu()).toBe("19%");
    selectWorkspace("w2");
    expect(cpu()).toBe("96%");
    selectWorkspace("w");
    socket.receive({ type: "hosts_update", hosts: [local] });
    expect(cpu()).toBeUndefined();
    selectWorkspace("w2");
    expect(cpu()).toBe("96%");
    socket.drop();
    expect(cpu()).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    const fresh = FakeSocket.instances.at(-1)!;
    act(() => fresh.open());
    expect(cpu()).toBeUndefined();
    fresh.receive({ type: "system_status", cpuUsage: 44, memTotal: 8, memUsed: 6, quota: [] });
    expect(cpu()).toBe("44%");
  });
  it("does not mix center CPU and memory with the first device when no workspace is open", () => {
    render(<App />);
    const socket = FakeSocket.instances.at(-1)!;
    act(() => socket.open());
    socket.receive({
      type: "init",
      workspaces: [],
      config: { presets: [], models: [], commands: [], hosts: {} },
      hosts: [
        { ...desktop(true), accounts: ["QA"], metrics: { cpuUsage: 16, memTotal: 4, memUsed: 1 } },
      ],
    });
    socket.receive({ type: "system_status", cpuUsage: 96, memTotal: 8, memUsed: 7, quota: [] });
    expect(screen.getByLabelText("Account").textContent).toContain("QA");
    expect(document.querySelectorAll(".sidebar .status-bar-fill")).toHaveLength(0);
  });
  it.each(["one-dark", "bloom"])(
    "shows active cloud device accounts and limits without machine metrics in %s",
    (theme) => {
      vi.stubEnv("MODE", "cloudflare");
      vi.stubGlobal("matchMedia", (query: string) =>
        Object.assign(new EventTarget(), { matches: query.includes("768px") }),
      );
      const stop = startAppearance();
      try {
        updateAppearance({ theme });
        const socket = boot([]);
        const other = {
          id: "other",
          type: "remote",
          label: "Other",
          connected: true,
          accounts: ["Foreign"],
        };
        const host = {
          id: "local",
          type: "remote",
          label: "Desktop",
          connected: true,
          accounts: ["QA", "Dev"],
          defaultAccount: "Dev",
        };
        const quota = [
          {
            source: "codex",
            label: "Codex",
            fiveHour: { utilization: 0.37, resetsAt: 1800000000 },
            sevenDay: { utilization: 0.52, resetsAt: 1800000000 },
          },
        ];
        const sidebar = document.querySelector(".sidebar")!;
        socket.receive({ type: "hosts_update", hosts: [other, { ...host, quota }] });
        expect(sidebar.textContent).toContain("Codex 5h");
        expect(sidebar.textContent).toContain("37%");
        expect(sidebar.textContent).toContain("52%");
        expect(sidebar.textContent).not.toMatch(/\b(CPU|Mem|Foreign)\b/);
        if (theme === "bloom") fireEvent.click(sidebar.querySelector("summary")!);
        const account = screen.getByLabelText<HTMLSelectElement>("Account");
        expect(account.value).toBe("Dev");
        fireEvent.change(account, { target: { value: "QA" } });
        expect(socket.frames().at(-1)).toEqual({
          type: "set_default_account",
          account: "QA",
          hostId: "local",
        });
        socket.receive({ type: "hosts_update", hosts: [other, { ...host, defaultAccount: "QA" }] });
        expect(screen.getByLabelText<HTMLSelectElement>("Account").value).toBe("QA");
        expect(sidebar.textContent).not.toContain("Codex 5h");
        socket.receive({ type: "hosts_update", hosts: [{ ...host, accounts: [], quota }] });
        expect(sidebar.textContent).toContain("37%");
        expect(screen.queryByLabelText("Account")).toBeNull();
        socket.receive({ type: "hosts_update", hosts: [other] });
        expect(sidebar.textContent).not.toMatch(/37%|Foreign/);
        expect(sidebar.querySelector(".drawer-usage,.system-status-panel")).toBeNull();
      } finally {
        act(() => updateAppearance({ theme: "one-dark" }));
        stop();
      }
    },
  );
  it.each(["image/jpeg", "", "application/octet-stream"])(
    "sends a phone image marked %s with its actual type without changing the original bytes",
    async (mime) => {
      vi.stubEnv("MODE", "cloudflare");
      const socket = boot([settled(1)]);
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(Response.json({ name: "截图.jpg", url: "uploaded.png" })),
      );
      const png = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        ),
        (c) => c.charCodeAt(0),
      );
      const photo = new File([png], "截图.jpg", { type: mime });
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: { files: [photo] },
      });
      type("photo");
      await send();
      await act(() => vi.advanceTimersByTimeAsync(1));
      const [, options] = vi.mocked(fetch).mock.calls[0];
      expect(options?.headers).toMatchObject({
        "Content-Type": "image/png",
        "X-Filename": encodeURIComponent(photo.name),
      });
      expect(options?.body).toBe(photo);
      expect(messages(socket)[0].images).toEqual([{ name: "截图.jpg", url: "uploaded.png" }]);
    },
  );

  it("keeps the image and text draft when the browser cannot convert a rejected photo", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([settled(1)]);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 415 })));
    vi.stubGlobal("alert", vi.fn());
    vi.stubGlobal(
      "Image",
      class {
        onerror?: () => void;
        set src(_value: string) {
          this.onerror?.();
        }
      },
    );
    attachImage("pending.png");
    type("photo");
    await send();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/screenshot/));
    expect(fetch).toHaveBeenCalledOnce();
    expect(messages(socket)).toHaveLength(0);
    expect(composer().value).toBe("photo");
    expect(screen.getByAltText("pending.png")).toBeTruthy();
  });

  it("keeps a cloud command attachment when a text-only echo does not confirm the image", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([settled(1)]);
    const createPreview = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ name: "pending.png", url: "uploaded" }))),
    );
    fireEvent.click(document.querySelector(".btn-quote")!);
    attachImage("图片 pending.png");
    type("/model");
    await send();
    await act(() => vi.advanceTimersByTimeAsync(10000));
    const [, options] = vi.mocked(fetch).mock.calls[0];
    expect(options?.headers).toMatchObject({
      "X-Filename": encodeURIComponent("图片 pending.png"),
    });
    expect(options?.body).toBeInstanceOf(File);
    expect(createPreview).toHaveBeenCalledTimes(1);
    expect(messages(socket)[0]).toMatchObject({
      content: "/model",
      images: [{ name: "pending.png", url: "uploaded" }],
    });
    socket.receive({
      type: "new_message",
      workspaceId: "w1",
      message: {
        kind: "user",
        id: "other",
        agentId: null,
        status: "done",
        content: "/model",
        timestamp: 3000,
      },
    });
    await act(async () => {});
    expect(composer().value).toBe("/model");
    expect(screen.getByAltText("图片 pending.png")).toBeTruthy();
    expect(document.querySelector(".quote-bar")).toBeTruthy();
  });

  const echo = (content: string, id = "sent", quoteId?: string) => ({
    type: "new_message",
    workspaceId: "w1",
    message: {
      kind: "user",
      id,
      agentId: null,
      status: "done",
      timestamp: 9000,
      content,
      forwardRef: quoteId
        ? { messageId: quoteId, fromAgent: "Alice", preview: "done 1" }
        : undefined,
    },
  });
  it.each(["text", "quote", "both"])(
    "preserves a second tab's newer %s and the rest of its draft through reload",
    async (change) => {
      vi.stubEnv("MODE", "cloudflare");
      const history = [settled(1), settled(2)];
      const first = boot(history);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("original");
      await send();
      boot(history);
      const second = document.querySelectorAll("textarea")[1];
      const expected = change === "quote" ? "original" : "new draft";
      expect(second.value).toBe("original");
      if (change !== "quote") fireEvent.change(second, { target: { value: expected } });
      if (change !== "text") fireEvent.click(document.querySelectorAll(".btn-quote")[3]);
      first.receive(echo("original", "first", "s1"));
      await act(async () => {});
      expect(composer().value).toBe("");
      expect(second.value).toBe(expected);
      window.dispatchEvent(new Event("pagehide"));
      cleanup();
      boot(history);
      expect(composer().value).toBe(expected);
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe(
        change === "text" ? "done 1" : "done 2",
      );
    },
  );
  it("restores both in-flight legacy workspace drafts and quotes on reload without replaying either", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const first = boot([settled(1)], { others: ["w2"] });
    fireEvent.click(document.querySelector(".btn-quote")!);
    type("first");
    await send();
    await send();
    selectWorkspace("w2");
    first.receive({
      type: "workspace_messages",
      workspaceId: "w2",
      messages: [settled(2)],
      hasMore: false,
    });
    fireEvent.click(document.querySelector(".btn-quote")!);
    type("second");
    await send();
    await send();
    expect(messages(first)).toHaveLength(2);
    first.drop();
    await act(async () => {});
    cleanup();
    const fresh = boot([settled(1)], { others: ["w2"] });
    first.receive(echo("first", "stale", "s1"));
    selectWorkspace("w");
    expect(composer().value).toBe("first");
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
    selectWorkspace("w2");
    expect(composer().value).toBe("second");
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 2");
    expect(messages(fresh)).toEqual([]);
  });
  it("does not confirm a second legacy send with a duplicate of a previous echo", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([]);
    type("same");
    await send();
    socket.receive(echo("same", "earlier"));
    await act(async () => {});
    expect(composer().value).toBe("");
    type("same");
    await send();
    socket.receive(echo("same", "earlier"));
    await act(async () => {});
    expect(composer().value).toBe("same");
    socket.receive(echo("same", "next"));
    await act(async () => {});
    expect(composer().value).toBe("");
  });
  it("keeps a replacement attachment from another tab when a legacy send completes", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const image = (name: string) =>
      new File(["image"], name, { type: "image/png", lastModified: 10 });
    let saved = [image("old.png")];
    const db = {
      onclose: () => {},
      transaction: () => {
        const tx = {
          oncomplete: () => {},
          objectStore: () => ({
            get: () => {
              const read = { result: saved, onsuccess: () => {} };
              void Promise.resolve().then(() => read.onsuccess());
              return read;
            },
            put: (files: File[]) => {
              saved = files;
            },
            delete: () => {
              saved = [];
            },
          }),
        };
        void Promise.resolve()
          .then(() => Promise.resolve())
          .then(() => tx.oncomplete());
        return tx;
      },
    };
    const open = { result: db, onsuccess: () => {} };
    vi.stubGlobal("indexedDB", { open: () => open });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ name: "old.png", url: "uploaded" }))),
    );
    const socket = boot([settled(1)]);
    try {
      await act(async () => {
        open.onsuccess();
        await vi.advanceTimersByTimeAsync(0);
      });
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("image");
      await send();
      await act(() => vi.advanceTimersByTimeAsync(10000));
      expect(messages(socket)[0].images).toEqual([{ name: "old.png", url: "uploaded" }]);
      saved = [image("new.png")];
      const frame = echo("image", "sent", "s1");
      socket.receive({
        ...frame,
        message: { ...frame.message, images: messages(socket)[0].images },
      });
      await act(async () => {});
      expect(composer().value).toBe("");
      expect(saved.map((f) => f.name)).toEqual(["new.png"]);
      expect(localStorage.getItem("agent-team.draft.w1")).toBe("image");
      expect(localStorage.getItem("agent-team.draft.quote.w1")).toContain("done 1");
    } finally {
      db.onclose();
    }
  });
  it("keeps a final IME edit made without an input event across a rejected send and reload", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([]);
    type("earlier");
    composer().value = "earlier 输入";
    await send();
    socket.receive({ type: "error", message: "unavailable" });
    await act(async () => {});
    expect(localStorage.getItem("agent-team.draft.w1")).toBe("earlier 输入");
    cleanup();
    boot([]);
    expect(composer().value).toBe("earlier 输入");
  });
  describe("acknowledged sends", () => {
    const ack = (clientId: unknown, ok = true, workspaceId = "w1") => ({
      type: "send_ack",
      workspaceId,
      clientId,
      ok,
      error: ok ? undefined : "Agent not found",
    });
    const start = (messages: Message[] = [], others: string[] = []) => {
      vi.stubEnv("MODE", "cloudflare");
      return boot(messages, { sendAck: true, others });
    };
    it("requires the exact positive ACK and retains edits across an explicit rejection", async () => {
      const socket = start([settled(1)]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("review");
      await send();
      await send();
      await waitForWrite(socket);
      expect(messages(socket)).toHaveLength(1);
      const id = messages(socket)[0].clientId;
      expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
      socket.receive(echo("review", "msg", "s1"));
      socket.receive({ type: "error", message: "unrelated" });
      socket.receive(ack("wrong"));
      socket.receive(ack(id, true, "w2"));
      socket.receive({ ...ack(id), ok: "true" });
      await act(async () => {});
      expect(composer().value).toBe("review");
      expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-busy")).toBe("true");
      socket.receive(ack(id, false));
      await act(async () => {});
      expect(composer().value).toBe("review");
      expect(document.querySelector(".error-toast")?.textContent).toContain("Agent not found");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
      await send();
      await waitForWrite(socket, 2);
      expect(messages(socket)[1]).toEqual(messages(socket)[0]);
      type("next");
      socket.receive(ack(id));
      socket.drop();
      await act(async () => {});
      expect(composer().value).toBe("next");
      expect(document.querySelector(".quote-bar-preview")).toBeNull();
    });
    it("keeps unknown sends on timeout and disconnect and ignores late responses on the dead socket", async () => {
      const socket = start([settled(1)]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("hold");
      await send();
      await waitForWrite(socket);
      const sent = messages(socket)[0];
      expect(sent.clientId).toBeTruthy();
      expect(document.querySelector(".error-toast")?.textContent).toMatch(
        /history.*reload|reload.*history/i,
      );
      await act(() => vi.advanceTimersByTimeAsync(20001));
      expect(composer().value).toBe("hold");
      expect(messages(socket)).toHaveLength(1);
      await send();
      await waitForWrite(socket, 2);
      expect(messages(socket)[1]).toEqual(sent);
      socket.drop();
      socket.receive(ack(sent.clientId));
      await act(() => vi.advanceTimersByTimeAsync(2100));
      const fresh = FakeSocket.instances.at(-1)!;
      act(() => fresh.open());
      await send();
      expect(messages(fresh)).toEqual([]);
      openSocket(fresh, [AGENT], [], true);
      await act(async () => {});
      expect(messages(fresh)).toEqual([]);
      expect(composer().value).toBe("hold");
      await send();
      await waitForWrite(fresh);
      expect(messages(fresh)).toEqual([sent]);
      socket.receive(ack(sent.clientId));
      await act(async () => {});
      expect(composer().value).toBe("hold");
      fresh.receive(ack(sent.clientId));
      await act(async () => {});
      expect(composer().value).toBe("");
      expect(document.querySelector(".quote-bar")).toBeNull();
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("hold");
      await send();
      await waitForWrite(fresh, 2);
      expect(messages(fresh)[1].clientId).not.toBe(sent.clientId);
    });
    it("correlates identical text per workspace and does not clear an edited quote", async () => {
      const { webcrypto } = await import("node:crypto");
      vi.stubGlobal("crypto", webcrypto);
      const socket = start([settled(1), settled(2)], ["w2"]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("same");
      await send();
      await waitForWrite(socket);
      fireEvent.click(document.querySelectorAll(".btn-quote")[1]);
      selectWorkspace("w2");
      type("same");
      const digest = webcrypto.subtle.digest.bind(webcrypto.subtle);
      vi.spyOn(webcrypto.subtle, "digest").mockImplementationOnce(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return digest(...args);
      });
      await send();
      await waitForWrite(socket, 2);
      const [first, second] = messages(socket);
      expect(first.clientId).not.toBe(second.clientId);
      socket.receive(ack(first.clientId));
      socket.receive(ack(second.clientId, false, "w2"));
      await act(async () => {});
      expect(composer().value).toBe("same");
      selectWorkspace("w");
      expect(composer().value).toBe("");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 2");
    });
    const waitForWrite = async (socket: FakeSocket, count = 1) =>
      act(async () => {
        await vi.waitFor(() => expect(messages(socket)).toHaveLength(count), { interval: 10 });
      });
    it("protects portable drafts and retries on a Node center without changing other sends", async () => {
      const db = mockOutbox();
      try {
        render(<App />);
        const socket = openPortable(false);
        await act(async () => {});
        type("portable draft");
        await send();
        await waitForWrite(socket);
        const first = messages(socket)[0];
        expect(first.clientId).toBeTruthy();
        expect(db.sends.size).toBe(1);
        expect(composer().value).toBe("portable draft");
        socket.receive({ ...ack(first.clientId, false), error: "Device offline" });
        await act(async () => {});
        expect(composer().value).toBe("portable draft");
        socket.receive({ type: "hosts_update", hosts: [desktop(true)] });
        await send();
        await waitForWrite(socket, 2);
        expect(messages(socket)[1]).toEqual(first);
        socket.receive(ack(first.clientId));
        await act(async () => {});
        expect(composer().value).toBe("");
        expect(db.sends.size).toBe(0);
        selectWorkspace("w2");
        await act(async () => {});
        type("center draft");
        await send();
        expect(messages(socket)[2]).toEqual({
          type: "send_message",
          workspaceId: "w2",
          content: "center draft",
        });
        expect(composer().value).toBe("");
      } finally {
        db.close();
      }
    });
    it("reuses an uncertain send across a reload and another tab, each awaiting its own receipt", async () => {
      const db = mockOutbox();
      try {
        const first = start([settled(1)]);
        await act(async () => {});
        fireEvent.click(document.querySelector(".btn-quote")!);
        type("shared");
        await send();
        await waitForWrite(first);
        const original = messages(first)[0];
        expect(db.sends.size).toBe(1);
        cleanup();
        const second = start([settled(1)]);
        await act(async () => {});
        expect(messages(second)).toEqual([]);
        expect(composer().value).toBe("shared");
        expect(document.querySelector(".quote-bar-preview")).toBeTruthy();
        const third = start([settled(1)]);
        await act(async () => {});
        const other = document.querySelectorAll("textarea")[1];
        fireEvent.keyDown(other, { key: "Enter" });
        await send();
        await waitForWrite(second);
        await waitForWrite(third);
        expect(messages(second)[0]).toEqual(original);
        expect(messages(third)[0]).toEqual(original);
        second.receive(ack(original.clientId));
        await act(async () => {});
        expect(composer().value).toBe("");
        expect(other.value).toBe("shared");
        third.receive(ack(original.clientId));
        await act(async () => {});
        expect(other.value).toBe("");
        expect(db.sends.size).toBe(0);
      } finally {
        db.close();
      }
    });
    it("reserves before upload and resends the same original bytes with a different URL and the same ID", async () => {
      const db = mockOutbox();
      try {
        let uploads = 0;
        const reservations: number[] = [];
        vi.stubGlobal(
          "fetch",
          vi.fn(() => {
            reservations.push(db.sends.size);
            return Promise.resolve(Response.json({ name: "画.png", url: "/upload/" + ++uploads }));
          }),
        );
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        vi.stubGlobal(
          "Image",
          class {
            onerror?: () => void;
            set src(_value: string) {
              this.onerror?.();
            }
          },
        );
        const socket = start([]);
        await act(async () => {});
        const attach = (bytes: string) =>
          fireEvent.change(document.querySelector('input[type="file"]')!, {
            target: { files: [picture("画.png", bytes)] },
          });
        attach("old");
        type("photo");
        await send();
        await waitForWrite(socket);
        const first = messages(socket)[0];
        expect(reservations).toEqual([1]);
        socket.receive(ack(first.clientId, false));
        await act(async () => {});
        expect(screen.getByAltText("画.png")).toBeTruthy();
        await send();
        await waitForWrite(socket, 2);
        const second = messages(socket)[1];
        expect(second.clientId).toBe(first.clientId);
        expect(second.images).not.toEqual(first.images);
        socket.receive(ack(second.clientId, false));
        await act(async () => {});
        fireEvent.click(document.querySelector(".image-preview-remove")!);
        attach("new");
        await send();
        await waitForWrite(socket, 3);
        const third = messages(socket)[2];
        expect(third.clientId).not.toBe(first.clientId);
        socket.receive(ack(first.clientId));
        await act(async () => {});
        expect(composer().value).toBe("photo");
        socket.receive(ack(third.clientId));
        await act(async () => {});
        expect(composer().value).toBe("");
        expect(screen.queryByAltText("画.png")).toBeNull();
      } finally {
        db.close();
      }
    });
    it("does not restore the previous image and quote when typing during ACK cleanup", async () => {
      const db = mockOutbox();
      try {
        const ids = new Set(["w1"]);
        const { result } = renderHook(() => useDraftStorage("w1", ids));
        await act(async () => {});
        const image = { file: picture("one.png", "old"), preview: "blob:test" };
        const extras = { images: [image], quote: { id: "q", agentId: "bob", content: "old" } };
        const input = result.current.inputMapRef.current;
        input.set("w1", "old");
        act(() => result.current.updateExtras(() => extras));
        await act(async () => {});
        act(() => {
          result.current.confirmSend(extras, input.snapshot("w1"));
          input.set("w1", "next");
        });
        await act(async () => {});
        expect(db.images.has("w1")).toBe(false);
        expect(localStorage.getItem("agent-team.draft.quote.w1")).toBeNull();
        expect(localStorage.getItem("agent-team.draft.w1")).toBe("next");
      } finally {
        db.close();
      }
    });
    it("still sends text and warns about reload when both draft and retry database opens stall", async () => {
      const req = { onsuccess() {}, result: { close: vi.fn() } };
      let onDeliveryOpen: (() => void) | undefined;
      vi.stubGlobal("indexedDB", {
        open: (name: string) => {
          if (name === "agent-team.delivery") onDeliveryOpen?.();
          return req;
        },
      });
      const socket = start([]);
      type("keep going");
      await act(() => vi.advanceTimersByTimeAsync(5000));
      const deliveryOpened = new Promise<void>((resolve) => {
        onDeliveryOpen = resolve;
      });
      await send();
      await act(() => deliveryOpened);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(messages(socket)[0]?.clientId).toBeTruthy();
      expect(document.querySelector(".error-toast")?.textContent).toMatch(
        /history.*reload|reload.*history/i,
      );
      socket.receive(ack(messages(socket)[0].clientId));
      await act(async () => {});
      expect(composer().value).toBe("");
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(localStorage.getItem("agent-team.draft.w1")).toBeNull();
      cleanup();
      start([]);
      expect(composer().value).toBe("");
    });
    it("keeps the legacy protocol when the capability is explicitly false", async () => {
      const socket = boot([], { sendAck: false });
      type("legacy");
      await send();
      expect(messages(socket)).toEqual([
        { type: "send_message", workspaceId: "w1", content: "legacy" },
      ]);
      expect(composer().value).toBe("");
    });
  });
  it("limits cloud settings to Appearance until a device comes online", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const fetch = vi.fn(() => Promise.resolve(Response.json({ version: "v", groups: [] })));
    vi.stubGlobal("fetch", fetch);
    const socket = boot([]);
    fireEvent.click(screen.getByTitle("Settings"));
    expect(screen.getByLabelText("Theme")).toBeTruthy();
    expect(screen.queryByText("Login")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    remote(socket);
    expect(screen.getByLabelText<HTMLSelectElement>("Configuration").value).toBe("local");
    expect(screen.queryByText("Center")).toBeNull();
    expect(fetch).toHaveBeenCalledWith("api/settings?host=local", expect.anything());
    await act(async () => {});
  });
  it("retains ordinary sending and center settings in a remote-only standard build", async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json({ version: "v", groups: [] })));
    vi.stubGlobal("fetch", fetch);
    const socket = boot([]);
    remote(socket);
    type("first");
    await send();
    expect(composer().value).toBe("");
    fireEvent.click(screen.getByTitle("Settings"));
    expect(screen.getByText("Login")).toBeTruthy();
    expect(screen.getByText("Center")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("api/settings", expect.anything());
    await act(async () => {});
  });
  it("keeps legacy remote text and quote after rejection, then clears only on the matching queued echo", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([settled(1)], { others: ["w2"] });
    remote(socket);
    const content = "@Nobody please review this message";
    fireEvent.click(document.querySelector(".btn-quote")!);
    type(content);
    await send();
    await send();
    expect(messages(socket)).toHaveLength(1);
    socket.receive({ type: "error", message: "Agent not found: Nobody" });
    await act(async () => {});
    expect(composer().value).toBe(content);
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
    type("please review");
    await send();
    const echo = {
      type: "new_message",
      workspaceId: "w1",
      message: {
        kind: "user",
        id: "ok",
        content: "please review",
        timestamp: 6030,
        status: "queued",
        queuedFor: "a1",
        agentId: null,
        forwardRef: { messageId: "s1", preview: "done 1", fromAgent: "Alice" },
      },
    };
    socket.receive({ ...echo, workspaceId: "w2" });
    socket.receive({ ...echo, message: { ...echo.message, id: "peer", from: { name: "Peer" } } });
    socket.receive({
      ...echo,
      message: { ...echo.message, id: "unquoted", forwardRef: undefined },
    });
    socket.receive({ ...echo, message: { ...echo.message, id: "other", content: "different" } });
    await act(async () => {});
    expect(composer().value).toBe("please review");
    expect(messages(socket)).toHaveLength(2);
    socket.receive(echo);
    socket.drop();
    await act(async () => {});
    expect(composer().value).toBe("");
    expect(document.querySelector(".quote-bar")).toBeNull();
  });
  it.each(["disconnect", "timeout", "probe"])(
    "keeps the legacy remote draft on %s without a matching echo",
    async (failure) => {
      vi.stubEnv("MODE", "cloudflare");
      const socket = boot([settled(1)]);
      remote(socket);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("hold me");
      await send();
      if (failure === "disconnect") socket.drop();
      if (failure === "probe") setVisibility("visible");
      await act(async () => {
        if (failure !== "disconnect")
          await vi.advanceTimersByTimeAsync(failure === "probe" ? 6000 : 20001);
      });
      expect(composer().value).toBe("hold me");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
      expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-busy")).toBe("false");
      expect(document.querySelector(".error-toast")?.textContent).toContain("not confirmed");
    },
  );
  it("keeps edits while a legacy remote echo is in flight", async () => {
    vi.stubEnv("MODE", "cloudflare");
    const socket = boot([settled(1), settled(2)]);
    remote(socket);
    type("sent");
    await send();
    type("new input");
    fireEvent.click(document.querySelector(".btn-quote")!);
    socket.receive({
      type: "new_message",
      workspaceId: "w1",
      message: {
        kind: "user",
        id: "new",
        content: "sent",
        timestamp: 8000,
        status: "done",
        agentId: null,
      },
    });
    await act(async () => {});
    expect(composer().value).toBe("new input");
    expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
  });
  it("leaves legacy frames unchanged and clears a locally accepted legacy send", async () => {
    const socket = boot([]);
    type("hello");
    await send();
    expect(messages(socket)).toEqual([
      { type: "send_message", workspaceId: "w1", content: "hello" },
    ]);
    expect(composer().value).toBe("");
  });
  it.each(["throw", "close"])(
    "keeps an unsent legacy draft if the socket fails during the write (%s)",
    async (failure) => {
      const socket = boot([settled(1)]);
      fireEvent.click(document.querySelector(".btn-quote")!);
      type("keep me");
      const write = vi.spyOn(socket, "send").mockImplementationOnce(() => {
        if (failure === "throw") throw new DOMException("closed", "InvalidStateError");
        socket.close();
      });
      await send();
      expect(write).toHaveBeenCalledOnce();
      expect(composer().value).toBe("keep me");
      expect(document.querySelector(".quote-bar-preview")?.textContent).toBe("done 1");
      expect(document.querySelector(".error-toast")).toBeTruthy();
    },
  );
  it("keeps retyped text even when it matches the original draft exactly", async () => {
    const socket = boot([]);
    setVisibility("visible");
    type("same");
    await send();
    type("");
    type("same");
    socket.receive({ type: "pong" });
    await act(async () => {});
    expect(composer().value).toBe("same");
  });
  it("does not delete a new draft matching a held send only after trimming", async () => {
    const socket = boot([]);
    setVisibility("visible");
    type("hello");
    await send();
    type("hello\n");
    socket.receive({ type: "pong" });
    await act(async () => {});
    expect(composer().value).toBe("hello\n");
    expect(localStorage.getItem("agent-team.draft.w1")).toBe("hello\n");
  });
});

it.each(["Files", "Changes"])(
  "uses the visible desktop Bloom drawer width when maximising %s after resize",
  (title) => {
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(new EventTarget(), { matches: query.includes("reduce") }),
    );
    const resize = (width: number) => {
      vi.stubGlobal("innerWidth", width);
      fireEvent(window, new Event("resize"));
    };
    const drag = (x: number, dx: number) => {
      fireEvent.mouseDown(document.querySelector(".app > .resize-handle")!, { clientX: x });
      fireEvent.mouseMove(document, { clientX: x + dx });
      fireEvent.mouseUp(document);
    };
    const stop = startAppearance();
    try {
      updateAppearance({ theme: "bloom" });
      resize(1200);
      boot([]);
      drag(304, 196);
      fireEvent.click(screen.getByTitle(title));
      fireEvent.click(document.querySelector(".side-panel-max")!);
      const inset = () => document.querySelector<HTMLElement>(".side-panel.maximized")!.style.left;
      expect(inset()).toBe("500px");
      resize(800);
      expect(inset()).toBe("390px");
      resize(1200);
      expect(inset()).toBe("500px");
      resize(800);
      drag(390, -20);
      expect(inset()).toBe("370px");
      expect(document.querySelector<HTMLElement>(".sidebar")!.style.width).toBe("370px");
    } finally {
      act(() => updateAppearance({ theme: "one-dark" }));
      stop();
    }
  },
);

it("moves a single desktop Bloom toolbar between the header and side panel for both workspace types", () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("768px")
      ? media
      : Object.assign(new EventTarget(), { matches: query.includes("reduce") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });

    const sock = boot([]);
    const rail = document.querySelector(".app > .side-rail")!;
    const files = rail.querySelector('[title="Files"]')!;
    const changes = rail.querySelector('[title="Changes"]')!;
    const position = (side: boolean, count: number) => {
      expect(document.querySelectorAll(".app > .side-rail,.header-rail")).toHaveLength(1);
      expect(document.querySelector(".app > .side-rail")).toBe(rail);
      expect(rail.querySelectorAll(".rail-btn")).toHaveLength(count);
      expect(rail.matches(".side-panel ~ .side-rail")).toBe(side);
      expect(rail.querySelector('[title="Files"]')).toBe(files);
      expect(rail.querySelector('[title="Changes"]')).toBe(changes);
    };
    position(false, 2);
    fireEvent.click(files);
    position(true, 2);
    fireEvent.click(changes);
    position(true, 2);
    fireEvent.click(changes);
    position(false, 2);
    sock.receive({
      type: "init",
      workspaces: [
        {
          id: "w1",
          name: "Lead",
          cwd: "/test",
          project: "Demo",
          hostId: "local",
          agents: [AGENT],
          messages: [],
          createdAt: 0,
          projectLink: { projectId: "p1", role: "lead" },
        },
      ],
      projects: [
        {
          id: "p1",
          name: "Demo",
          root: "/test",
          leadWorkspaceId: "w1",
          createdAt: 1,
          objectives: [],
        },
      ],
      config: { presets: [], models: [], commands: [], hosts: {} },
      hosts: [],
    });
    position(false, 3);
    expect(rail.querySelector(".rail-page")?.getAttribute("title")).toBe("Objectives of Demo");
    fireEvent.click(files);
    position(true, 3);
    fireEvent.click(screen.getByLabelText("Close Files"));
    position(false, 3);
    fireEvent.click(changes);
    position(true, 3);
    fireEvent.keyDown(document.querySelector(".side-panel")!, { key: "Escape" });
    position(false, 3);
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("keeps desktop Bloom ready for typing with fixed usage and switches both controls back on phones", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("768px")
      ? media
      : Object.assign(new EventTarget(), { matches: query.includes("reduce") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });

    const socket = boot([settled(1)], {
      agents: [AGENT, { ...AGENT, id: "b", name: "Bob", isDefault: false }],
    });
    socket.receive({
      type: "system_status",
      cpuUsage: 34,
      memTotal: 8192,
      memUsed: 4096,
      quota: [
        {
          label: "Studio",
          fiveHour: { utilization: 0.25, resetsAt: 1800000000 },
          sevenDay: { utilization: 0.37, resetsAt: 1800000000 },
        },
      ],
    });
    const editor = composer();
    const desktop = () => {
      expect(
        document.querySelector(
          ".ui-write,.ui-idle,.ui-clearance,.usage-toggle,details.drawer-usage",
        ),
      ).toBeNull();
      expect(editor.tabIndex).toBe(0);
      expect(editor.hasAttribute("aria-hidden")).toBe(false);
      expect(document.querySelector(".input-row .btn-attach:enabled")).toBeTruthy();
      const usage = screen.getByRole("region", { name: "Usage and accounts" });
      expect(usage.textContent).toContain("34%");
      expect(usage.querySelector(".usage-peak")?.textContent).toContain("Studio 7d");
      expect(usage.querySelector(".usage-scroll")?.textContent).toContain("Studio 5h");
      expect(usage.querySelectorAll(".drawer-diagnostics button")).toHaveLength(2);
    };
    desktop();
    act(() => editor.focus());
    fireEvent.change(editor, { target: { value: "first" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await act(async () => {});
    expect(socket.frames().find((f) => f.type === "send_message")?.content).toBe("first");
    expect(editor.value).toBe("");
    expect(document.activeElement).toBe(editor);
    act(() => editor.blur());
    fireEvent.click(screen.getByText("CPU"));
    desktop();
    for (const agentId of ["a1", "b"])
      socket.receive({ type: "agent_busy", workspaceId: "w1", agentId });
    expect(document.querySelectorAll(".ui-interrupts .btn-abort")).toHaveLength(2);
    for (const name of ["Stop Alice", "Stop all"])
      fireEvent.click(screen.getByRole("button", { name }));
    expect(
      socket
        .frames()
        .filter((f) => f.type === "interrupt")
        .map((f) => f.agentId),
    ).toEqual(["a1", undefined]);
    const phone = (matches: boolean) =>
      act(() => {
        media.matches = matches;
        media.dispatchEvent(new Event("change"));
      });
    phone(true);
    expect(document.querySelector(".ui-idle .ui-write")).toBeTruthy();
    expect(document.querySelector("details.drawer-usage:not([open]) .usage-toggle")).toBeTruthy();
    fireEvent.click(screen.getByText("CPU"));
    expect(document.querySelector("details.drawer-usage[open]")).toBeTruthy();
    phone(false);
    desktop();
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});

it("keeps desktop Bloom's workspace drawer and right panels in place when dragging, searching, and returning to the chosen message", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("768px")
      ? media
      : Object.assign(new EventTarget(), { matches: query.includes("reduce") }),
  );
  const stop = startAppearance();
  try {
    updateAppearance({ theme: "bloom" });
    const mine = (id: string): Message => ({
      id,
      kind: "user",
      agentId: null,
      content: "Question " + id,
      timestamp: 1,
      status: "done",
    });
    const socket = boot([mine("older"), settled(1), mine("recent"), live]);
    const sidebar = document.querySelector<HTMLElement>(".sidebar")!;
    expect(sidebar.hidden).toBe(false);
    expect(sidebar.hasAttribute("inert")).toBe(false);
    expect(document.querySelector(".ui-drawer-scrim,.sidebar-overlay,.header-rail")).toBeNull();
    fireEvent.click(screen.getByTitle("Close workspaces"));
    expect(sidebar.hidden).toBe(true);
    fireEvent.click(screen.getByLabelText("Open workspaces"));
    expect(sidebar.hidden).toBe(false);
    expect(document.querySelector(".side-rail .bloom-icon")).toBeTruthy();
    fireEvent.click(document.querySelector('.side-rail [title="Files"]')!);
    const files = document.querySelector(".side-panel")!;
    expect(files).toBeTruthy();
    const editor = composer();
    act(() => editor.focus());
    fireEvent.change(editor, { target: { value: "draft in desktop" } });
    act(() => editor.blur());
    const older = document.querySelector("#msg-older .message-body")!;
    const recent = document.querySelector("#msg-recent .message-body")!;
    const chat = scroller();
    const geo = { top: 1300, height: 1900, client: 600 };
    fakeGeometry(chat, geo);
    vi.spyOn(chat, "getBoundingClientRect").mockReturnValue(new DOMRect(304, 100, 620, 600));
    vi.spyOn(older, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(510, 890 - geo.top, 295, 76),
    );
    const pointer = {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      clientX: 780,
      clientY: 400,
      button: 0,
      buttons: 1,
    };
    fireEvent.pointerDown(recent, pointer);
    fireEvent.pointerMove(recent, { ...pointer, clientX: 600 });
    fireEvent.pointerUp(recent, { ...pointer, clientX: 600, buttons: 0 });
    await act(async () => vi.dynamicImportSettled());
    const panel = chat.closest(".main-panel")!;
    expect(panel.querySelectorAll(".sent-card")).toHaveLength(2);
    expect(document.querySelector(".side-panel")).toBe(files);
    expect(sidebar.hasAttribute("inert")).toBe(false);
    fireEvent.click(screen.getByLabelText("Search my messages"));
    fireEvent.change(screen.getByLabelText("Filter my messages"), { target: { value: "older" } });
    expect(panel.querySelectorAll(".sent-card")).toHaveLength(1);
    const card = panel.querySelector(".sent-card")!;
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(515, 292, 300, 90));
    fireEvent.click(card);
    socket.receive(delta("continued response"));
    frame();
    expect(document.querySelector(".sent-view")).toBeNull();
    expect(older.getBoundingClientRect().top).toBe(292);
    vi.spyOn(recent, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(510, 1740 - geo.top, 295, 76),
    );
    const after = () => parseFloat(chat.style.getPropertyValue("--landing-after")) || 0;
    Object.defineProperty(chat, "scrollHeight", {
      configurable: true,
      get: () => geo.height + after(),
    });
    fireEvent.click(document.querySelector(".sent-entry")!);
    await act(async () => vi.dynamicImportSettled());
    const last = [...panel.querySelectorAll(".sent-card")].find((c) =>
      c.textContent?.includes("recent"),
    )!;
    vi.spyOn(last, "getBoundingClientRect").mockReturnValue(new DOMRect(515, 292, 300, 90));
    fireEvent.click(last);
    expect(after()).toBe(148);
    fireEvent.scroll(chat);
    geo.height += 44;
    socket.receive(delta("more"));
    frame();
    expect(recent.getBoundingClientRect().top).toBe(292);
    geo.height += 200;
    socket.receive(delta("more still"));
    frame();
    expect(after()).toBe(0);
    expect(recent.getBoundingClientRect().top).toBe(292);
    geo.top = geo.height - geo.client;
    fireEvent.scroll(chat);
    geo.height += 30;
    socket.receive(delta("follow again"));
    frame();
    expect(geo.top).toBe(geo.height);

    expect(composer().value).toBe("draft in desktop");
    expect(document.querySelector(".side-panel")).toBe(files);
    fireEvent.click(document.querySelector('.side-rail [title="Changes"]')!);
    expect(
      document.querySelector('.side-rail [title="Changes"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    act(() => {
      media.matches = true;
      media.dispatchEvent(new Event("change"));
    });
    expect(sidebar.hasAttribute("inert")).toBe(true);
    expect(document.querySelector(".header-rail")).toBeTruthy();
    expect(composer().value).toBe("draft in desktop");
    act(() => {
      media.matches = false;
      media.dispatchEvent(new Event("change"));
    });
    expect(sidebar.hasAttribute("inert")).toBe(false);
    expect(document.querySelector(".header-rail")).toBeNull();
    expect(composer().value).toBe("draft in desktop");
  } finally {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  }
});
