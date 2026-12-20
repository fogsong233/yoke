import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NavigationContext, useNavigation } from "../src/core/navigation";
import { useWorkspaceControllers } from "../src/core/controllers/useWorkspaceControllers";
import type { HostInfo, Project, Workspace } from "../src/state/useServer";
import { useServer } from "../src/state/useServer";
import { ConfirmDialog } from "../src/workspace/dialogs";
import { InspectorDock } from "../src/themes/workbench/InspectorDock";
import { SurfaceProvider } from "../src/surface/SurfaceProvider";
import styles from "../src/themes/workbench/inspector.css?raw";
import { mockOutbox } from "./ack-store";
import { FakeSocket } from "./fakeSocket";

const share = { id: "docs", label: "Docs", version: "593a87e1-7208-40bc-ab1c-ef95f878cde6" };
const local: HostInfo = {
  id: "local",
  label: "Local",
  connected: true,
  type: "local",
  shares: [share],
};
const remote: HostInfo = {
  id: "remote",
  label: "Remote",
  connected: true,
  type: "remote",
  taskChat: true,
  shares: [share],
};
const agent = { id: "a", name: "Builder", model: "model", avatar: "", color: "", isDefault: true };
const project: Project = {
  id: "p",
  name: "Workspace project",
  root: "/repo",
  leadWorkspaceId: "main",
  createdAt: 0,
  objectives: [],
};
const path = "frontend/webview/src/registry.ts";

function workspace(over: Partial<Workspace> = {}): Workspace {
  return {
    id: "main",
    name: "Main",
    cwd: "/repo",
    project: "",
    hostId: "local",
    agents: [agent],
    messages: [],
    createdAt: 0,
    ...over,
  };
}

function Harness({ show = true }: { show?: boolean }) {
  const server = useServer();
  const { nav } = useNavigation(null);
  const { controllers, drafts } = useWorkspaceControllers(server, nav, true);
  const [tasksOpen, setTasks] = useState(false);
  const [modal, setModal] = useState(false);
  return (
    <NavigationContext.Provider value={nav}>
      <div className="wb-root">
        <button onClick={() => setTasks(true)}>Show tasks</button>
        <button onClick={() => setModal(true)}>Show confirmation</button>
        <main className="wb-stage">
          <textarea
            aria-label="Draft"
            value={controllers.composer.text}
            ref={controllers.composer.attachTextarea}
            onChange={(e) =>
              controllers.composer.changeText(e.currentTarget.value, e.currentTarget.selectionStart)
            }
          />
        </main>
        {show && (
          <SurfaceProvider center={server.surfaceCenter}>
            <InspectorDock
              server={server}
              nav={nav}
              drafts={drafts}
              controllers={controllers}
              openSettings={() => nav.patch({ settings: "General" })}
              tasksOpen={tasksOpen}
              onToggleTasks={() => setTasks((open) => !open)}
            />
          </SurfaceProvider>
        )}
        {modal && (
          <ConfirmDialog
            title="Keep this open?"
            body="Confirm"
            confirmLabel="Confirm"
            onConfirm={() => setModal(false)}
            onClose={() => setModal(false)}
          />
        )}
      </div>
    </NavigationContext.Provider>
  );
}

function boot(
  hash: string,
  workspaces: Workspace[] = [workspace()],
  hosts = [local, remote],
  projects: Project[] = [],
) {
  history.replaceState(null, "", hash);
  const view = render(<Harness />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => socket.open());
  const receive = (frame: unknown) => act(() => socket.receive(frame));
  receive({
    type: "init",
    workspaces,
    projects,
    hosts,
    config: { presets: [], models: [], commands: [] },
  });
  return { ...view, socket, receive };
}

function filesFor(cwd: string) {
  const root = cwd.replaceAll("\\", "/");
  const entries = (name: string, dir: boolean) => ({ name, dir, size: 17 });
  const dirs: Record<string, ReturnType<typeof entries>[]> = {
    ".": [entries("frontend", true), entries("README.md", false)],
    frontend: [entries("webview", true)],
    "frontend/webview": [entries("src", true)],
    "frontend/webview/src": [entries("registry.ts", false), entries("next.txt", false)],
  };
  const load = vi.fn((url: string) => {
    const query = new URL(url, document.baseURI).searchParams;
    const key = (query.get("path") ?? "").replace(root + "/", "").replace(root, ".");
    return Promise.resolve(
      dirs[key]
        ? Response.json({ kind: "dir", path: key, entries: dirs[key], truncated: false })
        : [path, "frontend/webview/src/next.txt"].includes(key)
          ? Response.json({
              kind: "text",
              path: key,
              content:
                key === "frontend/webview/src/next.txt"
                  ? "first\nsecond\nother\n"
                  : "first\nsecond\nthird\n",
              size: 19,
              truncated: false,
            })
          : Response.json({ error: "Unknown file" }, { status: 404 }),
    );
  });
  vi.stubGlobal("fetch", load);
  return load;
}

function selectText(node: Node, from: number, to: number) {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent(document, new Event("selectionchange"));
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  mockOutbox();
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["/repo", "D:\\repo"])(
  "anchors a relative deep link at %s and keeps the tree and preview visible",
  async (cwd) => {
    filesFor(cwd);
    const workspaces = [
      workspace({ cwd, projectLink: { projectId: "p", role: "lead" } }),
      workspace({
        id: "other",
        cwd: "/remote/repo",
        hostId: "remote",
        projectLink: { projectId: "p", role: "worker" },
      }),
    ];
    const view = boot(
      `#/workspace/main/files/${path}?line=2`,
      workspaces,
      [local, remote],
      [project],
    );
    const tree = screen.getByRole("group", { name: "File explorer" });
    const selected = await within(tree).findByRole("button", { name: "registry.ts" });
    expect(
      within(tree).getByRole("button", { name: "webview" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(selected.getAttribute("aria-current")).toBe("location");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Folder" }).value).toBe("main");
    expect(screen.queryByRole("option", { name: "Elsewhere" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "File path" }).textContent).toContain(
      "frontendwebviewsrcregistry.ts",
    );
    expect(view.container.querySelector<HTMLElement>(".code-mark")?.style.top).toBe("18px");
    view.rerender(<Harness show={false} />);
    expect(location.hash).toBe(`#/workspace/main/files/${path}?line=2`);
    view.rerender(<Harness />);
    expect(await screen.findByRole("group", { name: "File source" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Parent folder" }));
    expect(location.hash).toContain("/frontend/webview/src");
    act(() => history.back());
    await waitFor(() => expect(location.hash).toBe(`#/workspace/main/files/${path}?line=2`));
    expect(await screen.findByRole("group", { name: "File source" })).toBeTruthy();
  },
);

it("quotes clicked and Shift-clicked lines and still accepts a native text range", async () => {
  filesFor("/repo");
  const { container, socket } = boot(`#/workspace/main/files/${path}`);
  const source = await screen.findByRole("group", { name: "File source" });
  const gutter = source.querySelector(".code-gutter")!;
  fireEvent.click(gutter, { clientY: 2 });
  fireEvent.click(gutter, { clientY: 21, shiftKey: true });
  expect(screen.getByText("L1–2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ask in chat" }));
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Draft" });
  expect(draft.value).toContain(
    "`frontend/webview/src/registry.ts:1-2`\n```typescript\nfirst\nsecond\n```",
  );
  expect(screen.queryByText("L1–2")).toBeNull();
  fireEvent.click(
    await within(screen.getByRole("group", { name: "File explorer" })).findByRole("button", {
      name: "next.txt",
    }),
  );
  await waitFor(() =>
    expect(container.querySelector(".code-text code")?.textContent).toBe("first\nsecond\nother\n"),
  );
  selectText(container.querySelector(".code-text code")!.firstChild!, 7, 9);
  fireEvent.click(screen.getByRole("button", { name: "Ask in chat" }));
  expect(draft.value).toContain("`frontend/webview/src/next.txt:2`\n```\nsecond\n```");
  expect(socket.frames().some((frame) => frame.type === "send")).toBe(false);
});

it("opens a real renamed diff, quotes it and returns to the source", async () => {
  const loadFiles = filesFor("/repo");
  const fetcher = vi.fn(async (url: string) => {
    const parsed = new URL(url, document.baseURI);
    if (parsed.pathname === "/api/diff")
      return Response.json({
        top: "/repo",
        branch: "test",
        base: "main",
        against: "main",
        truncated: false,
        files: [
          { path, oldPath: "frontend/webview/src/old.ts", status: "renamed", added: 1, removed: 1 },
        ],
      });
    if (parsed.pathname === "/api/diff/file")
      return Response.json({
        path,
        binary: false,
        truncated: false,
        diff: "@@ -1,2 +1,2 @@\n-old line\n+new line\n rest\n",
      });
    return loadFiles(url);
  });
  vi.stubGlobal("fetch", fetcher);
  const { container } = boot("#/workspace/main/changes");
  fireEvent.click(await screen.findByRole("button", { name: /registry.ts/ }));
  await waitFor(() =>
    expect(container.querySelector(".diff-add .diff-code")?.textContent).toBe("new line"),
  );
  expect(container.querySelector(".diff-del .diff-code")?.textContent).toBe("old line");
  const request = fetcher.mock.calls
    .map(([url]) => new URL(url, document.baseURI))
    .find((url) => url.pathname === "/api/diff/file");
  expect(Object.fromEntries(request!.searchParams)).toEqual({
    ws: "main",
    dir: "/repo",
    path,
    old: "frontend/webview/src/old.ts",
    against: "main",
  });
  fireEvent.click(container.querySelector(".diff-del .diff-gutter")!);
  fireEvent.click(container.querySelector(".diff-add .diff-gutter")!, { shiftKey: true });
  fireEvent.click(screen.getByRole("button", { name: "Ask in chat" }));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Draft" }).value).toContain(
    "```diff\n-old line\n+new line\n```",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByRole("group", { name: "File source" })).toBeTruthy();
});

it("uses local Tasks display, stops the correct tasks and preserves other dialogs on Escape", async () => {
  filesFor("/repo");
  const runners = [
    {
      ...agent,
      backgroundTasks: [
        { id: "shell", type: "local_bash", description: "npm test", since: Date.now() - 5000 },
      ],
    },
    {
      ...agent,
      id: "sleeper",
      name: "Sleeper",
      wake: { at: Date.now() + 50_000, reason: "Wait for review" },
    },
  ];
  const { socket } = boot("#/workspace/main/agents/a", [workspace({ agents: runners })]);
  expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
  act(() => {
    history.replaceState(null, "", "#/workspace/main");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));
  expect(location.hash).toBe("#/workspace/main");
  expect(screen.getByRole("tab", { name: "Tasks 2" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Stop npm test" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(socket.frames()).toEqual(
    expect.arrayContaining([
      { type: "cancel_subagent", workspaceId: "main", agentId: "a", taskId: "shell" },
      { type: "cancel_wakeup", workspaceId: "main", agentId: "sleeper" },
    ]),
  );
  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
  const resize = screen.getByRole("separator", { name: "Resize inspector" });
  fireEvent.pointerDown(resize, { pointerId: 1, button: 0, clientX: 500 });
  fireEvent.pointerMove(resize, { pointerId: 1, clientX: 400 });
  fireEvent.pointerUp(resize, { pointerId: 1, clientX: 400 });
  expect(resize.getAttribute("aria-valuenow")).toBe("540");
  fireEvent.doubleClick(resize);
  expect(resize.getAttribute("aria-valuenow")).toBe("440");
  fireEvent.click(screen.getByRole("button", { name: "Maximize inspector" }));
  expect(location.hash).toContain("max=1");
  fireEvent.click(screen.getByRole("button", { name: "Show confirmation" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByText("Keep this open?")).toBeNull();
  expect(screen.getByRole("button", { name: "Restore inspector" })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Maximize inspector" })).toBeTruthy();
  await screen.findByRole("button", { name: "README.md" });
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
});

it("opens a versioned share without a workspace, steps back and invalidates a revoked share", async () => {
  const load = vi.fn((url: string) => {
    const query = new URL(url, document.baseURI).searchParams;
    return Promise.resolve(
      query.get("path") === "."
        ? Response.json({
            kind: "dir",
            path: ".",
            entries: [{ name: "same.txt", dir: false, size: 14 }],
            truncated: false,
          })
        : Response.json({
            kind: "text",
            path: "same.txt",
            content: "shared content",
            size: 14,
            truncated: false,
          }),
    );
  });
  vi.stubGlobal("fetch", load);
  const { receive } = boot("#/devices", [], [{ ...local, connected: false }, remote]);
  fireEvent.click(
    within(screen.getByRole("region", { name: "Remote" })).getByRole("button", {
      name: "Docs read-only",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "same.txt" }));
  expect(await screen.findByText("shared content")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
  expect(
    load.mock.calls.every(([url]) => {
      const query = new URL(url, document.baseURI).searchParams;
      return (
        query.get("device") === "remote" &&
        query.get("share") === share.id &&
        query.get("version") === share.version &&
        !query.has("ws")
      );
    }),
  ).toBe(true);
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("shared content")).toBeNull());
  expect(screen.getByRole("button", { name: "same.txt" })).toBeTruthy();
  receive({
    type: "hosts_update",
    hosts: [{ ...remote, shares: [{ ...share, version: "8ac2732b-14af-4240-8b27-ef162b6adfad" }] }],
  });
  expect(screen.getByRole("alert").textContent).toContain("Shared folder unavailable");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.getByRole("region", { name: "Remote" })).toBeTruthy();
});

it("offers the phone screen in Devices without watching or suggesting desktop configuration", () => {
  const { socket, receive } = boot("#/devices", [], [{ ...remote, codexOnly: true, shares: [] }]);
  receive({
    type: "surface_state",
    surface: {
      id: "android:screen",
      hostId: remote.id,
      title: "Android 屏幕",
      kind: "android",
      available: true,
      width: 1080,
      height: 2160,
      controlMode: "idle",
      projection: "idle",
    },
  });
  const device = within(screen.getByRole("region", { name: "Remote" }));
  expect(device.getByRole("button", { name: "查看屏幕" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(device.queryByText(/config.toml/)).toBeNull();
  expect(device.getByRole("button", { name: "New chat on Remote" })).toBeTruthy();
  expect(socket.frames().some((frame) => frame.type === "surface_watch")).toBe(false);
});

it("grants search to explicit devices and quotes only the selected text from the pinned result", async () => {
  const load = vi.fn((_url: string) =>
    Promise.resolve(
      Response.json({
        kind: "text",
        path: "result.txt",
        content: "public private",
        size: 14,
        truncated: false,
      }),
    ),
  );
  vi.stubGlobal("fetch", load);
  const { socket, receive } = boot("#/devices", [workspace({ task: true, cwd: "" })]);
  fireEvent.click(screen.getByRole("button", { name: "Search across devices" }));
  const dialog = screen.getByRole("dialog", { name: "Allow task search" });
  expect(
    within(dialog).getByRole<HTMLButtonElement>("button", { name: "Allow once" }).disabled,
  ).toBe(true);
  for (const host of [local, remote])
    fireEvent.change(within(dialog).getByLabelText(host.label), { target: { value: share.id } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Allow once" }));
  const grant = socket.frames().find((frame) => frame.type === "grant_task_search");
  expect(grant).toMatchObject({
    workspaceId: "main",
    agentId: "a",
    targets: [local, remote].map(({ id }) => ({
      device: id,
      share: share.id,
      version: share.version,
    })),
  });
  receive({
    type: "task_search_status",
    workspaceId: "main",
    agentId: "a",
    requestId: grant?.requestId,
    state: "done",
    runs: [remote, local].map(({ id }, i) => ({
      device: id,
      status: "done",
      result: {
        partial: false,
        files: [{ path: "result.txt", size: 14, modified: 42, revision: String(i).repeat(64) }],
      },
    })),
  });
  expect(await screen.findByText(/Remote · Docs · 1 match/)).toBeTruthy();
  const result = screen.getByText(/Remote · Docs · 1 match/).closest("details")!;
  fireEvent.click(result.querySelector("summary")!);
  fireEvent.click(within(result).getByRole("button", { name: /result.txt/ }));
  const preview = screen.getByRole("dialog", { name: "Shared files" });
  await within(preview).findByText("public private");
  const url = new URL(load.mock.calls[0][0], document.baseURI);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    device: "remote",
    share: share.id,
    version: share.version,
    revision: "0".repeat(64),
    path: "result.txt",
  });
  selectText(preview.querySelector(".code-text code")!.firstChild!, 0, 6);
  fireEvent.click(within(preview).getByRole("button", { name: /Add to draft/ }));
  const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Draft" }).value;
  expect(text).toContain("Remote · Docs · result.txt:1");
  expect(text).toContain("public");
  expect(text).not.toContain("private");
  expect(socket.frames().some((frame) => frame.type === "send")).toBe(false);
});

it("scopes the split, width reservation and selection styles to Workbench", () => {
  expect(styles).toMatch(
    /\.wb-root \.wb-file-explorer\[data-preview="true"\][^{]*\{[^}]*grid-template-rows: 35% minmax\(0, 1fr\)/,
  );
  expect(styles).toContain("var(--wb-stage-min, 390px)");
  expect(styles).toContain("var(--wb-primary-reserved, 0px)");
  expect(styles).not.toMatch(/gradient\(/);
});
