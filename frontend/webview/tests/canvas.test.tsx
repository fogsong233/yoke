import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Canvas, useCanvas, type Content, type Tab } from "../src/layout";

const key = "agent-team.studio.layouts";
const chat = { kind: "chat", owner: "Alice" } as const;
const file = { kind: "file", owner: "a", ref: { path: "README.md" } } as const;
const desktop = { kind: "screen", hostId: "linux", title: "Desktop", surfaceId: "screen" } as const;
const browser = { ...desktop, surfaceId: "browser", title: "Browser" };
function label(tab: Tab) {
  return tab.kind === "chat" ? tab.owner : tab.kind === "file" ? tab.ref.path : tab.kind;
}

function Harness({
  scope = "a",
  initial,
  activate,
  closed,
}: {
  scope?: string;
  initial?: Content;
  activate?: (tab: Tab) => void;
  closed?: (tabs: Tab[]) => void;
}) {
  const canvas = useCanvas(scope, initial);
  return (
    <>
      <button onClick={() => canvas.open({ kind: "tasks" })}>Tasks source</button>
      <button onClick={() => canvas.open({ kind: "devices" })}>Devices source</button>
      <button onClick={() => canvas.open({ kind: "board", projectId: "project" })}>
        Board source
      </button>
      <button onClick={() => canvas.open(chat)}>Chat source</button>
      <button onClick={() => canvas.open(file)} onPointerDown={(e) => canvas.startDrag(e, file)}>
        File source
      </button>
      <Canvas
        canvas={canvas}
        label={label}
        onActivate={activate}
        onClose={closed}
        render={(tab) => <p>{label(tab)}</p>}
      />
    </>
  );
}

afterEach(() => vi.unstubAllGlobals());

function tab(name: string) {
  return screen.getByRole("tab", { name });
}
function source(name: string) {
  fireEvent.click(screen.getByText(`${name} source`));
}
function menu(name: string) {
  fireEvent.click(screen.getByRole("menuitem", { name }));
}
function drag(from: HTMLElement, x: number, y: number, to: HTMLElement = document.body) {
  fireEvent.pointerDown(from, {
    isPrimary: true,
    pointerId: 1,
    button: 0,
    clientX: 50,
    clientY: 16,
  });
  fireEvent.pointerMove(to, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(to, { pointerId: 1, clientX: x, clientY: y });
}

it("handles wheel overflow, keyboard context menus, middle close and pin protection", () => {
  const closed = vi.fn();
  render(<Harness closed={closed} />);
  for (const title of ["Tasks", "Devices", "Board"]) source(title);
  const strip = screen.getByRole("tablist");
  Object.defineProperties(strip, { scrollWidth: { value: 320 }, clientWidth: { value: 200 } });
  fireEvent.wheel(strip, { deltaY: 35 });
  expect(strip.scrollLeft).toBe(35);
  fireEvent.wheel(strip, { deltaX: 20, deltaY: 35 });
  expect(strip.scrollLeft).toBe(35);
  const task = tab("tasks");
  fireEvent.keyDown(task, { key: "F10", shiftKey: true });
  menu("Pin");
  fireEvent(task, new MouseEvent("auxclick", { button: 1, bubbles: true }));
  expect(task.isConnected).toBe(true);
  fireEvent.contextMenu(tab("board"));
  menu("Close to the Left");
  expect(closed).toHaveBeenLastCalledWith([expect.objectContaining({ kind: "devices" })]);
  expect(screen.queryByRole("tab", { name: "devices" })).toBeNull();
  fireEvent.contextMenu(tab("board"));
  menu("Close All");
  expect(screen.getAllByRole("tab")).toEqual([task]);
  fireEvent.contextMenu(task);
  menu("Close");
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.getByRole("tabpanel", { name: "Empty group" })).toBeTruthy();
});

it("isolates tabs and pins by project and perspective and reuses destinations", () => {
  const { rerender } = render(<Harness />);
  source("Tasks");
  source("Tasks");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  fireEvent.contextMenu(tab("tasks"));
  menu("Pin");
  rerender(<Harness scope="b" />);
  expect(screen.queryByRole("tab")).toBeNull();
  source("Devices");
  rerender(<Harness />);
  expect(screen.getByRole("tab", { name: "tasks", selected: true })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "devices" })).toBeNull();
  rerender(<Harness scope="agent" initial={chat} />);
  expect(screen.getAllByRole("tab")).toEqual([tab("Alice")]);
});

it("restores screen pins by device and surface without a workspace and omits transient data", () => {
  const { result, rerender, unmount } = renderHook((scope: string) => useCanvas(scope), {
    initialProps: "",
  });
  act(() => result.current.open(desktop));
  act(() => result.current.pin(result.current.active!));
  act(() => result.current.open(browser));
  act(() => result.current.open({ ...browser, title: "Review" }));
  expect(result.current.tabs).toHaveLength(2);
  act(() => result.current.pin(result.current.active!));
  rerender("a");
  act(() => result.current.open(file));
  act(() => result.current.open({ kind: "search", requestId: 9 }));
  act(() =>
    result.current.open({
      kind: "trace",
      trace: { id: "1", title: "Output", output: "sensitive-output" },
    }),
  );
  expect(localStorage.getItem(key)).not.toContain("sensitive-output");
  expect(localStorage.getItem(key)).not.toContain("requestId");
  unmount();
  const restored = renderHook((scope: string) => useCanvas(scope), { initialProps: "" });
  const canvas = () => restored.result.current;
  expect(canvas().tabs).toMatchObject([
    { ...desktop, pinned: true },
    { ...browser, title: "Review", pinned: true },
  ]);
  act(() => canvas().close("tab", canvas().tabs[0].id));
  expect(canvas().selection).toMatchObject({ surfaceId: "browser" });
  act(() => canvas().pin(canvas().active!));
  restored.rerender("a");
  expect(canvas().tabs).toMatchObject([file]);
  expect(canvas().selection).toMatchObject(file);
});

it("restores long file paths, active lines and pins without using paths for IDs", () => {
  const owner = "normal-workspace";
  const path = `${"a/".repeat(2033)}a.txt`;
  const { result, unmount } = renderHook(() => useCanvas(owner));
  act(() => result.current.open({ kind: "board", projectId: "p" }));
  act(() => result.current.pin(result.current.active!));
  act(() => result.current.open({ kind: "file", owner, ref: { path } }));
  act(() => result.current.open({ kind: "file", owner, ref: { path, line: 17 } }));
  expect(result.current.active!.length).toBeLessThan(4096);
  unmount();
  const restored = renderHook(() => useCanvas(owner));
  expect(restored.result.current.tabs).toHaveLength(2);
  expect(restored.result.current.tabs.some((tab) => tab.pinned && tab.kind === "board")).toBe(true);
  expect(restored.result.current.selection).toMatchObject({
    kind: "file",
    owner,
    ref: { path, line: 17 },
  });
});

it("skips unsupported saved tabs and broken branches without dropping valid peers", () => {
  localStorage.setItem(
    key,
    JSON.stringify([
      {
        scope: "a",
        maximized: true,
        root: {
          kind: "split",
          axis: "x",
          ratio: 0.5,
          a: { kind: "unknown" },
          b: {
            kind: "group",
            focused: false,
            tabs: [
              { content: { kind: "newer-type" }, active: true },
              { content: { kind: "devices" }, active: false, pinned: true },
              { content: { kind: "tasks" }, active: false },
              { content: { kind: "file", ref: {} }, active: false },
            ],
          },
        },
      },
    ]),
  );
  const restored = renderHook(() => useCanvas("a"));
  expect(restored.result.current.tabs).toMatchObject([
    { kind: "devices", pinned: true },
    { kind: "tasks" },
  ]);
  expect(restored.result.current.maximized).toBe(false);
});

it("keeps chat mounted during adjacent opens and nested split, zooms and locally rejoins", () => {
  const activate = vi.fn();
  render(<Harness initial={chat} activate={activate} />);
  const chatPanel = screen.getByRole("tabpanel", { name: "Alice" });
  source("File");
  source("Devices");
  expect(screen.getAllByRole("tabpanel")).toHaveLength(2);
  expect(screen.getByRole("tabpanel", { name: "Alice" })).toBe(chatPanel);
  fireEvent.contextMenu(tab("devices"));
  menu("Split down");
  expect(screen.getAllByRole("tablist")).toHaveLength(3);
  expect(screen.getByRole("tabpanel", { name: "Alice" })).toBe(chatPanel);
  fireEvent.doubleClick(tab("devices"));
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Restore groups" })).toBeTruthy();
  fireEvent.doubleClick(tab("devices"));
  expect(screen.getAllByRole("tablist")).toHaveLength(3);
  fireEvent.contextMenu(tab("devices"));
  menu("Merge with adjacent group");
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(within(screen.getByRole("region", { name: "Group 1" })).getAllByRole("tab")).toHaveLength(
    2,
  );
  fireEvent.click(tab("Alice"));
  expect(activate).toHaveBeenLastCalledWith(expect.objectContaining(chat));
});

it("preserves group sizes and active tabs over a reload and narrow screen projection", () => {
  const { unmount } = render(<Harness initial={chat} />);
  source("File");
  const divider = screen.getByRole("separator", { name: "Resize groups" });
  fireEvent.keyDown(divider, { key: "Home" });
  expect(divider.getAttribute("aria-valuenow")).toBe("280");
  fireEvent.keyDown(divider, { key: "ArrowRight" });
  expect(divider.getAttribute("aria-valuenow")).toBe("292");
  unmount();
  render(<Harness initial={chat} />);
  const restored = screen.getByRole("separator", { name: "Resize groups" });
  expect(restored.getAttribute("aria-valuenow")).toBe("292");
  vi.stubGlobal("innerWidth", 390);
  fireEvent(window, new Event("resize"));
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  fireEvent.keyDown(tab("README.md"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(tab("Alice"));
  fireEvent.keyDown(tab("Alice"), { key: "Home" });
  expect(document.activeElement).toBe(tab("README.md"));
  fireEvent.click(tab("Alice"));
  expect(screen.getByRole("tabpanel", { name: "Alice" })).toBeTruthy();
  vi.stubGlobal("innerWidth", 1024);
  fireEvent(window, new Event("resize"));
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(
    screen.getByRole("separator", { name: "Resize groups" }).getAttribute("aria-valuenow"),
  ).toBe("292");
});

it("moves a tab to an edge, cancels with Escape and merges on a center drop", () => {
  render(<Harness />);
  source("Tasks");
  source("Board");
  drag(tab("board"), 950, 350);
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  const focus = screen.getByText("Board source");
  focus.focus();
  fireEvent.pointerDown(tab("board"), {
    isPrimary: true,
    pointerId: 3,
    button: 0,
    clientX: 640,
    clientY: 20,
  });
  tab("board").focus();
  fireEvent.pointerMove(document.body, { pointerId: 3, clientX: 130, clientY: 380 });
  expect(document.querySelector(".canvas-drop")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.pointerUp(document.body, { pointerId: 3, clientX: 130, clientY: 380 });
  expect(document.querySelector(".canvas-drop")).toBeNull();
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  drag(tab("board"), 230, 350);
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "board", selected: true })).toBeTruthy();
  drag(tab("board"), 100, 15, tab("tasks"));
  expect(screen.getAllByRole("tab")).toEqual([tab("board"), tab("tasks")]);
});

it("previews a resize without rewriting storage and cancels or commits by pointer ID", () => {
  render(<Harness initial={chat} />);
  source("File");
  const divider = screen.getByRole("separator", { name: "Resize groups" });
  const before = localStorage.getItem(key);
  const start = Number(divider.getAttribute("aria-valuenow"));
  const begin = () => {
    fireEvent.pointerDown(divider, { pointerId: 7, clientX: start });
    fireEvent.pointerMove(divider, { pointerId: 7, clientX: start - 75 });
    expect(divider.getAttribute("aria-valuenow")).toBe(String(start - 75));
    expect(localStorage.getItem(key)).toEqual(before);
  };
  begin();
  fireEvent.pointerCancel(divider, { pointerId: 7 });
  expect(divider.getAttribute("aria-valuenow")).toBe(String(start));
  begin();
  fireEvent.pointerUp(divider, { pointerId: 27 });
  expect(localStorage.getItem(key)).toEqual(before);
  fireEvent.pointerUp(divider, { pointerId: 7 });
  expect(localStorage.getItem(key)).not.toEqual(before);
  expect(divider.getAttribute("aria-valuenow")).toBe(String(start - 75));
  fireEvent.doubleClick(divider);
  expect(divider.getAttribute("aria-valuenow")).toBe("510");
});

it("follows successive resources beside the agent without altering the workspace", () => {
  const { result, rerender } = renderHook((scope: string) => useCanvas(scope, chat), {
    initialProps: "workspace",
  });
  act(() => result.current.open(file));
  act(() => result.current.maximize(true));
  rerender("agent");
  act(() => result.current.openBeside(chat, browser));
  act(() => result.current.openBeside(chat, desktop));
  expect(result.current.panes).toHaveLength(2);
  expect(result.current.panes[0].tabs).toMatchObject([browser, desktop]);
  expect(result.current.panes[1].tabs).toMatchObject([chat]);
  expect(result.current.selection).toMatchObject(desktop);
  rerender("workspace");
  expect(result.current.tabs).toMatchObject([file, chat]);
  expect(result.current.maximized).toBe(true);
  expect(result.current.selection).toMatchObject(file);
});

it("accepts an external file drop and restores the sibling when its last tab closes", () => {
  render(<Harness initial={chat} />);
  drag(screen.getByText("File source"), 40, 380);
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Close tab README.md" }));
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.getAllByRole("tab")).toEqual([tab("Alice")]);
});
