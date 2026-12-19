import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { createPortal } from "react-dom";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  appearanceReady,
  availableThemes,
  getAppearance,
  loadTheme,
  startAppearance,
  themes,
  updateAppearance,
  type Theme,
  type ThemeProps,
  type ThemeViews,
} from "../src/appearance";
import type { Message, Workspace } from "../src/state/useServer";
import { mockOutbox } from "./ack-store";
import { FakeSocket } from "./fakeSocket";

const mounts = vi.hoisted(() => ({ root: undefined as Root | undefined, loadLegacy: vi.fn() }));
vi.mock("react-dom/client", async (original) => {
  const client = await original<typeof import("react-dom/client")>();
  return {
    ...client,
    createRoot: (...args: Parameters<typeof client.createRoot>) => {
      const root = client.createRoot(...args);
      mounts.root = root;
      return root;
    },
  };
});
vi.mock("../src/legacy-styles", async (original) => {
  mounts.loadLegacy();
  return original<typeof import("../src/legacy-styles")>();
});

const key = "agent-team.appearance";
const themeId = "test-workbench";
const root = document.documentElement;
const manifests = themes.slice();
const initialScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
const styleText = () =>
  [...document.head.querySelectorAll("style")].map((style) => style.textContent).join("\n");

function TestRoot({ controllers, openSettings, children }: ThemeProps) {
  const { composer, session, tree, inspector } = controllers;
  return (
    <section aria-label="Standalone workspace">
      {children}
      <button onClick={openSettings}>Settings from theme</button>
      <button onClick={() => inspector.showFile("second", { path: "src/read.ts", line: 7 })}>
        Open file from second
      </button>
      <button onClick={() => tree.openSearchHit("first", "older")}>Jump from theme</button>
      <button onClick={() => inspector.tasks.show("agent")}>Tasks from theme</button>
      <button onClick={inspector.tasks.close}>Close tasks from theme</button>
      <output aria-label="Current message">{session.jumpTarget?.msgId}</output>
      <output aria-label="Current file">{inspector.files?.ref.path}</output>
      <output aria-label="Task agent">{inspector.tasks.agentId}</output>
      {tree.groups.flatMap((group) =>
        group.workspaces.map((ws) => (
          <button key={ws.id} onClick={() => session.onSelectWorkspace(ws.id)}>
            Switch to {ws.id}
          </button>
        )),
      )}
      {session.activeWs && (
        <textarea
          aria-label="Standalone draft"
          ref={composer.attachTextarea}
          onChange={(e) =>
            composer.changeText(e.currentTarget.value, e.currentTarget.selectionStart)
          }
          onKeyDown={(e) => composer.handleKeyDown(e)}
        />
      )}
    </section>
  );
}

const standalone: Theme = {
  id: themeId,
  name: "Test Workbench",
  standalone: true,
  defaultFor: "desktop",
  devices: ["desktop"],
  defaults: { font: "system", size: 14 },
  Root: TestRoot,
};

function workspace(id: string, messages: Message[] = []): Workspace {
  return {
    id,
    name: id,
    project: "",
    hostId: "local",
    cwd: "/repo",
    git: null,
    pr: null,
    agents: [
      { id: "agent", name: "Agent", model: "model", avatar: "", color: "", isDefault: true },
    ],
    messages,
    messagesLoaded: true,
    hasMore: !!messages.length,
    createdAt: 0,
  };
}

const message = (id: string, timestamp: number): Message => ({
  id,
  agentId: null,
  kind: "user",
  status: "done",
  content: id,
  timestamp,
});

beforeEach(() => {
  themes.push(standalone);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    removeItem: (name: string) => values.delete(name),
  });
});
afterEach(() => {
  act(() => mounts.root?.unmount());
  mounts.root = undefined;
  document.getElementById("root")?.remove();
  if (initialScrollIntoView)
    Object.defineProperty(Element.prototype, "scrollIntoView", initialScrollIntoView);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  themes.splice(0, themes.length, ...manifests);
  root.removeAttribute("data-theme");
  root.removeAttribute("data-layout");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("starts the real entry in a standalone root and keeps its history, draft and pending send through Bloom", async () => {
  const container = document.createElement("div");
  container.id = "root";
  document.body.append(container);
  history.replaceState(null, "", "#/workspace/first");
  localStorage.setItem(key, JSON.stringify({ theme: themeId }));
  Element.prototype.scrollIntoView = vi.fn();
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(Response.json({ version: "v", groups: [], kind: "dir", entries: [] })),
    ),
  );
  mockOutbox();
  await act(async () => {
    await import("../src/main");
    await appearanceReady();
  });

  expect(screen.getByRole("region", { name: "Standalone workspace" })).toBeTruthy();
  expect(container.querySelector(".app")).toBeNull();
  expect(mounts.loadLegacy).not.toHaveBeenCalled();
  expect(document.querySelector("[data-theme-styles]")).toBeNull();

  const socket = FakeSocket.instances.at(-1)!;
  await act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [workspace("first", [message("latest", 100)]), workspace("second")],
      config: { presets: [], models: [], commands: [], capabilities: { sendAck: true } },
    });
    return Promise.resolve();
  });
  const loadFrames = () => socket.frames().filter((frame) => frame.type === "load_messages");
  expect(loadFrames()).toMatchObject([{ workspaceId: "first" }]);
  fireEvent.click(screen.getByRole("button", { name: "Jump from theme" }));
  expect(loadFrames().at(-1)).toMatchObject({ workspaceId: "first", before: 100, limit: 200 });
  act(() =>
    socket.receive({
      type: "workspace_messages",
      workspaceId: "first",
      before: 100,
      hasMore: false,
      messages: [message("older", 10)],
    }),
  );
  expect(screen.getByLabelText("Current message").textContent).toBe("older");
  fireEvent.click(screen.getByRole("button", { name: "Switch to second" }));
  fireEvent.click(screen.getByRole("button", { name: "Switch to first" }));
  fireEvent.click(screen.getByRole("button", { name: "Tasks from theme" }));
  expect(location.hash).toBe("#/workspace/first/agents/agent");
  expect(screen.getByLabelText("Task agent").textContent).toBe("agent");
  fireEvent.click(screen.getByRole("button", { name: "Close tasks from theme" }));
  await waitFor(() => expect(location.hash).toBe("#/workspace/first"));
  fireEvent.click(screen.getByRole("button", { name: "Open file from second" }));
  const fileHash = "#/workspace/first/files/src/read.ts?owner=second&line=7";
  expect(location.hash).toBe(fileHash);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Standalone draft" });
  fireEvent.change(input, { target: { value: "send across themes" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const sendFrames = () => socket.frames().filter((frame) => frame.type === "send_message");
  await waitFor(() => expect(sendFrames()).toHaveLength(1));
  const clientId = sendFrames()[0].clientId;

  async function select(theme: string) {
    await act(async () => {
      updateAppearance({ theme });
      await appearanceReady();
    });
  }
  act(() => updateAppearance({ theme: "bloom" }));
  expect(root.dataset.theme).toBe(themeId);
  expect(screen.getByRole("region", { name: "Standalone workspace" })).toBeTruthy();
  expect(document.querySelector("[data-theme-styles]")).toBeNull();
  await act(appearanceReady);
  expect(root.dataset.layout).toBe("expressive");
  expect(styleText()).toContain("@keyframes bloom-lift");
  expect(styleText()).toContain("@keyframes bloom-spin");
  expect(container.querySelector<HTMLTextAreaElement>(".chat-input")?.value).toBe(
    "send across themes",
  );
  expect(mounts.loadLegacy).toHaveBeenCalledOnce();
  expect(location.hash).toBe(fileHash);

  await select(themeId);
  expect(document.querySelector("[data-theme-styles]")).toBeNull();
  expect(styleText()).not.toContain("@keyframes bloom-lift");
  expect(styleText()).not.toContain(".sent-entry");
  expect(root.style.getPropertyValue("--reading-size")).toBe("");
  expect(location.hash).toBe(fileHash);
  expect(screen.getByLabelText("Current file").textContent).toBe("src/read.ts");
  expect(FakeSocket.instances.at(-1)).toBe(socket);
  expect(loadFrames()).toHaveLength(4);

  const resumed = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Standalone draft" });
  expect(resumed.value).toBe("send across themes");
  fireEvent.keyDown(resumed, { key: "Enter" });
  expect(sendFrames()).toHaveLength(1);
  await act(() =>
    Promise.resolve(socket.receive({ type: "send_ack", workspaceId: "first", clientId, ok: true })),
  );
  expect(resumed.value).toBe("");

  themes.push({
    id: "legacy-root",
    name: "Legacy root with portal",
    defaults: { font: "sarasa", size: 13 },
    Root: ({ children }) => (
      <>
        {children}
        {createPortal(<div className="dialog">Legacy portal</div>, document.body)}
      </>
    ),
  });
  fireEvent.click(screen.getByRole("button", { name: "Settings from theme" }));
  const settings = screen.getByRole("dialog", { name: "Settings" });
  expect(settings.closest("[data-standalone-settings]")).toBeTruthy();
  await select("legacy-root");
  expect(screen.getByText("Legacy portal").parentElement).toBe(document.body);
  expect(styleText()).toContain(".dialog-overlay");
  expect(screen.getByRole("dialog", { name: "Settings" })).toBe(settings);
  expect(settings.closest("[data-standalone-settings]")).toBeNull();
  await select(themeId);
  expect(screen.queryByText("Legacy portal")).toBeNull();
  expect(screen.getByRole("dialog", { name: "Settings" })).toBe(settings);
  expect(settings.closest("[data-standalone-settings]")).toBeTruthy();
}, 20_000);

it("follows device defaults until a compatible theme is explicitly chosen", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  const stop = startAppearance();
  async function resize(mobile: boolean) {
    media.matches = mobile;
    media.dispatchEvent(new Event("change"));
    await appearanceReady();
  }
  try {
    await appearanceReady();
    expect(getAppearance().theme.id).toBe("workbench");
    updateAppearance({ size: 16 });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ size: 16 });
    await resize(true);
    expect(getAppearance().theme.id).toBe("bloom");
    expect(root.style.getPropertyValue("--font-size")).toBe("16px");
    await resize(false);
    expect(getAppearance().theme.id).toBe("workbench");
    updateAppearance({ theme: "lagoon" });
    await resize(true);
    expect(getAppearance().theme.id).toBe("lagoon");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ theme: "lagoon", size: 16 });
  } finally {
    stop();
  }
});

it("skips an unassembled default and never applies a plugin that finished after disposal", async () => {
  themes.unshift({
    ...standalone,
    id: "unassembled",
    Root: undefined,
  });
  const install = vi.fn();
  let resolve!: (views: ThemeViews) => void;
  const pending = new Promise<ThemeViews>((done) => (resolve = done));
  const plugin: Theme = {
    ...standalone,
    id: "delayed",
    Root: undefined,
    load: () => pending,
    apply: install,
  };
  themes.push(plugin);
  const stop = startAppearance();
  await appearanceReady();
  expect(availableThemes("desktop").map((theme) => theme.id)).not.toContain("unassembled");
  expect(getAppearance().theme.id).toBe("workbench");
  updateAppearance({ theme: plugin.id });
  const ready = appearanceReady();
  stop();
  resolve({ Root: TestRoot, stylesheet: ".obsolete-theme { color: red }" });
  await Promise.all([ready, loadTheme(plugin)]);
  expect(getAppearance().theme.id).toBe("workbench");
  expect(install).not.toHaveBeenCalled();
  expect(styleText()).not.toContain(".obsolete-theme");
});
