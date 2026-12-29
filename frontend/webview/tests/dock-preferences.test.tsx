import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useDock, zone } from "../src/layout/dock";
import { DockPanels } from "../src/layout/DockPanels";
import { setColorMode, startColorMode } from "../src/ui/colorMode";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

function Panels({ scope = "a" }: { scope?: string }) {
  const dock = useDock(scope);
  return (
    <div className="studio">
      <DockPanels
        dock={dock}
        scope={scope}
        files={{
          actions: (
            <button onClick={() => dock.reveal(dock.files === "files" ? "changes" : "files")}>
              Switch list
            </button>
          ),
          content: <div data-testid="tree">{dock.files}</div>,
        }}
        sessions={{
          count: 98,
          actions: null,
          content: <div data-testid="sessions">Sessions list</div>,
        }}
      />
    </div>
  );
}
const button = (name: string) => screen.getByRole("button", { name });
function menu(panel: string, name: string) {
  fireEvent.click(button(`${panel} panel actions`));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}
function bounds(name: string, top = 0) {
  const el = screen.getByRole("region", { name });
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 250, 360));
}
function drag(from: HTMLElement, x: number, y: number) {
  fireEvent.pointerDown(from, {
    pointerId: 4,
    isPrimary: true,
    button: 0,
    clientX: 80,
    clientY: 12,
  });
  fireEvent.pointerMove(document.body, { pointerId: 4, clientX: x, clientY: y });
  fireEvent.pointerUp(document.body, { pointerId: 4, clientX: x, clientY: y });
}

it("migrates saved color modes and writes the neutral preference", () => {
  localStorage.setItem("agent-team.appearance", JSON.stringify({ theme: "bloom", night: false }));
  const stop = startColorMode();
  expect(document.documentElement.dataset.theme).toBe("light");
  setColorMode("dark");
  expect(JSON.parse(localStorage.getItem("agent-team.appearance")!)).toEqual({ theme: "dark" });
  expect(document.documentElement.dataset.theme).toBe("dark");
  stop();
});

it("restores arrangement, sizes and folds per project while keeping the active panel", () => {
  const { result, rerender, unmount } = renderHook((id: string) => useDock(id), {
    initialProps: "one",
  });
  expect(result.current.config.first).toBe("files");
  act(() => result.current.place("sessions", "left"));
  expect(result.current.columns).toBe(true);
  act(() => result.current.patch({ width: 900, columns: 460, x: 0.57 }));
  act(() => result.current.toggle("sessions"));
  expect(result.current.folded).toEqual(["sessions"]);
  rerender("two");
  expect(result.current.folded).toEqual([]);
  expect(result.current.config).toMatchObject({
    mode: "rows",
    first: "files",
    active: "sessions",
    width: 250,
    columns: 474,
    x: 0.5,
    y: 0.52,
  });
  act(() => result.current.place("sessions", "merge"));
  act(() => result.current.patch({ width: 310, columns: 620, x: 0.66, y: 0.3 }));
  act(() => result.current.select("files"));
  rerender("one");
  expect(result.current.config.active).toBe("files");
  expect(result.current.width).toBe(460);
  expect(result.current.folded).toEqual(["sessions"]);
  unmount();
  const restored = renderHook((id: string) => useDock(id), { initialProps: "one" });
  expect(restored.result.current.config).toMatchObject({
    mode: "columns",
    active: "files",
    first: "sessions",
    width: 560,
    columns: 460,
    x: 0.57,
  });
  expect(restored.result.current.folded).toEqual(["sessions"]);
  restored.rerender("two");
  expect(restored.result.current.config).toMatchObject({
    mode: "merged",
    first: "files",
    active: "files",
    width: 310,
    columns: 620,
    x: 0.66,
    y: 0.3,
  });
  expect(restored.result.current.folded).toEqual([]);
});

it("previews a resize, cancels without saving and commits the final ratio", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(readonly preview: () => void) {}
      observe(el: HTMLElement) {
        Object.defineProperty(el, "clientHeight", { value: 606, configurable: true });
        this.preview();
      }
      disconnect() {}
    },
  );
  const { unmount } = render(<Panels />);
  const grip = screen.getByRole("separator", { name: "Resize panel heights" });
  const stored = localStorage.getItem("studio.dock");
  const begin = () => {
    fireEvent.pointerDown(grip, { pointerId: 7, button: 0, clientY: 312 });
    fireEvent.pointerMove(grip, { pointerId: 7, clientY: 228 });
    expect(grip.getAttribute("aria-valuenow")).toBe("228");
    expect(localStorage.getItem("studio.dock")).toBe(stored);
  };
  begin();
  fireEvent.keyDown(grip, { key: "Escape" });
  expect(grip.getAttribute("aria-valuenow")).toBe("312");
  begin();
  fireEvent.pointerUp(grip, { pointerId: 7, clientY: 228 });
  unmount();
  expect(renderHook(() => useDock("a")).result.current.config.y).toBe(0.38);
});

it("merges on header drops, detaches either grip and keeps the existing DOM and scrolling", () => {
  render(<Panels />);
  const tree = screen.getByTestId("tree");
  const list = screen.getByTestId("sessions");
  const scroll = tree.parentElement!;
  scroll.scrollTop = 42;
  fireEvent.scroll(scroll);
  bounds("Sessions", 370);
  drag(button("Files"), 12, 384);
  expect(button("Files").getAttribute("aria-pressed")).toBe("true");
  expect(list.closest("[hidden]")).toBeTruthy();
  bounds("Files and sessions");
  drag(button("Sessions"), 10, 180);
  expect(screen.getByRole("separator", { name: "Resize panel widths" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Sessions" }).style.gridColumn).toBe("1");
  menu("Sessions", "Merge as tabs");
  bounds("Files and sessions");
  drag(button("Sessions"), 126, 350);
  expect(screen.getByRole("separator", { name: "Resize panel heights" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Sessions" }).style.gridRow).toBe("3");
  expect(screen.getByTestId("tree")).toBe(tree);
  expect(screen.getByTestId("sessions")).toBe(list);
  expect(scroll.scrollTop).toBe(42);
});

it("keeps drag cancellation and invalid drops from changing the active panel", () => {
  render(<Panels />);
  bounds("Sessions", 370);
  const files = button("Files");
  fireEvent.pointerDown(files, {
    pointerId: 4,
    isPrimary: true,
    button: 0,
    clientX: 80,
    clientY: 12,
  });
  fireEvent.pointerMove(document.body, { pointerId: 4, clientX: 16, clientY: 510 });
  expect(screen.getByText("Move left")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.pointerUp(document.body, { pointerId: 4, clientX: 16, clientY: 510 });
  expect(screen.queryByText("Move left")).toBeNull();
  drag(files, 450, 580);
  expect(button("Files").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("separator", { name: "Resize panel heights" })).toBeTruthy();
});

it("retains the selected page and restores separate positions for files, changes and project lists", () => {
  const { rerender } = render(<Panels scope="b" />);
  menu("Files", "Merge as tabs");
  rerender(<Panels scope="a" />);
  const scroll = screen.getByTestId("tree").parentElement!;
  scroll.scrollTop = 122;
  fireEvent.scroll(scroll);
  fireEvent.click(button("Switch list"));
  expect(scroll.scrollTop).toBe(0);
  scroll.scrollTop = 35;
  fireEvent.scroll(scroll);
  menu("Files", "Merge as tabs");
  fireEvent.click(button("Sessions"));
  rerender(<Panels scope="b" />);
  expect(button("Sessions").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(button("Sessions"), { key: "ArrowLeft" });
  expect(button("Changes")).toBe(document.activeElement);
  expect(scroll.scrollTop).toBe(0);
  rerender(<Panels scope="a" />);
  expect(button("Changes").getAttribute("aria-pressed")).toBe("true");
  expect(scroll.scrollTop).toBe(35);
  fireEvent.click(button("Switch list"));
  expect(scroll.scrollTop).toBe(122);
});

it("allows keyboard filtering, returns focus on Escape, and scopes filters per project", () => {
  const { rerender } = render(<Panels />);
  fireEvent.click(button("Filter Files"));
  const search = screen.getByRole("searchbox", { name: "Filter Files" });
  expect(search).toBe(document.activeElement);
  fireEvent.change(search, { target: { value: "test" } });
  rerender(<Panels scope="b" />);
  expect(screen.queryByRole("searchbox")).toBeNull();
  rerender(<Panels scope="a" />);
  const restored = screen.getByRole<HTMLInputElement>("searchbox");
  expect(restored.value).toBe("test");
  fireEvent.keyDown(restored, { key: "Escape" });
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(document.activeElement).toBe(button("Files"));
});

it("puts folded rows at the bottom and only uses a narrow strip in columns", () => {
  render(<Panels />);
  const panels = document.querySelector<HTMLElement>(".dock-panels")!;
  fireEvent.click(button("Files"));
  expect(screen.getByRole("region", { name: "Files" }).style.gridRow).toBe("3");
  expect(panels.style.gridTemplateRows).toBe("minmax(0, 1fr) 6px 32px");
  menu("Sessions", "Side by side");
  fireEvent.click(button("Sessions"));
  expect(panels.style.gridTemplateColumns).toBe("minmax(0, 1fr) 6px 32px");
  expect(screen.getByTestId("sessions").closest("[hidden]")).toBeTruthy();
  fireEvent.click(button("Sessions"));
  expect(screen.getByRole("separator", { name: "Resize panel widths" })).toBeTruthy();
});

it("keeps the desktop column preference when projecting a phone drawer", () => {
  const { result, unmount } = renderHook(() => useDock("a"));
  act(() => result.current.place("sessions", "right"));
  unmount();
  const bounds = new DOMRect(0, 0, 240, 600);
  expect(zone(bounds, 5, 280)).toBe("left");
  expect(zone(bounds, 5, 280, true)).toBe("merge");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const phone = renderHook(() => useDock("a")).result.current;
  expect(phone.columns).toBe(false);
  expect(phone.config.mode).toBe("columns");
});
