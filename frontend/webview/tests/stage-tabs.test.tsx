import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { Stage } from "../src/shell/Stage";
import { useStageTabs } from "../src/shell/stageTabs";

function Harness({ scope = "a" }: { scope?: string }) {
  const tabs = useStageTabs(scope);
  return (
    <>
      <button onClick={() => tabs.open({ kind: "tasks" })}>Tasks source</button>
      <button onClick={() => tabs.open({ kind: "devices" })}>Devices source</button>
      <button onClick={() => tabs.open({ kind: "board", projectId: "project" })}>
        Board source
      </button>
      {tabs.selection && (
        <Stage
          tabs={tabs}
          scope={scope}
          onBack={() => {}}
          onClose={(action, id) => tabs.close(action, id)}
          label={(tab) => tab.kind}
        >
          {tabs.selection.kind}
        </Stage>
      )}
    </>
  );
}

it("handles wheel overflow, keyboard context menus, middle close and pin protection", () => {
  render(<Harness />);
  for (const title of ["Tasks", "Devices", "Board"])
    fireEvent.click(screen.getByText(title + " source"));
  const strip = screen.getByRole("tablist");
  Object.defineProperties(strip, { scrollWidth: { value: 320 }, clientWidth: { value: 200 } });
  fireEvent.wheel(strip, { deltaY: 35 });
  expect(strip.scrollLeft).toBe(35);
  fireEvent.wheel(strip, { deltaX: 20, deltaY: 35 });
  expect(strip.scrollLeft).toBe(35);

  const task = screen.getByRole("tab", { name: "tasks" });
  fireEvent.keyDown(task, { key: "F10", shiftKey: true });
  const menu = screen.getByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin" }));
  fireEvent(task, new MouseEvent("auxclick", { button: 1, bubbles: true }));
  expect(task.isConnected).toBe(true);
  fireEvent.contextMenu(screen.getByRole("tab", { name: "board" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Close to the Left" }));
  expect(screen.queryByRole("tab", { name: "devices" })).toBeNull();
  fireEvent.contextMenu(screen.getByRole("tab", { name: "board" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Close All" }));
  expect(screen.getAllByRole("tab")).toEqual([task]);
  fireEvent.contextMenu(task);
  fireEvent.click(screen.getByRole("menuitem", { name: "Close" }));
  expect(screen.queryByRole("tablist")).toBeNull();
});

it("isolates tabs between conversations and reuses an existing destination", () => {
  const { rerender } = render(<Harness />);
  fireEvent.click(screen.getByText("Tasks source"));
  fireEvent.click(screen.getByText("Tasks source"));
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  rerender(<Harness scope="b" />);
  expect(screen.queryByRole("tablist")).toBeNull();
  fireEvent.click(screen.getByText("Devices source"));
  rerender(<Harness />);
  expect(screen.getByRole("tab", { name: "tasks", selected: true })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "devices" })).toBeNull();
});

it("restores screen pins by device and surface even without a workspace, keeping private tabs scoped", () => {
  const { result, rerender, unmount } = renderHook((scope: string) => useStageTabs(scope), {
    initialProps: "",
  });
  const desktop = {
    kind: "screen" as const,
    hostId: "linux",
    title: "Desktop",
    surfaceId: "screen",
  };
  const browser = { ...desktop, surfaceId: "browser", title: "Browser" };
  act(() => result.current.open(desktop));
  act(() => result.current.pin(result.current.active!));
  rerender("a");
  act(() => result.current.open(browser));
  act(() => result.current.open({ ...browser, title: "Review" }));
  expect(result.current.tabs).toHaveLength(2);
  act(() => result.current.pin(result.current.active!));
  act(() => result.current.open({ kind: "file", owner: "a", ref: { path: "README.md" } }));
  act(() =>
    result.current.open({
      kind: "trace",
      trace: { id: "1", title: "Output", output: "sensitive-output" },
    }),
  );
  expect(localStorage.getItem("agent-team.stage.tabs.v1")).not.toContain("sensitive-output");
  unmount();
  const restored = renderHook((scope: string) => useStageTabs(scope), { initialProps: "b" });
  const stage = () => restored.result.current;
  expect(stage().tabs).toMatchObject([desktop, { ...browser, title: "Review" }]);
  act(() => stage().close("tab", stage().tabs[0].id));
  restored.rerender("");
  expect(stage().selection).toMatchObject({ surfaceId: "browser" });
  act(() => stage().pin(stage().active!));
  restored.rerender("a");
  expect(stage().tabs).toMatchObject([{ kind: "file", owner: "a" }]);
});

it("restores the active file and unrelated pins when the computed tab ID exceeds path limits", () => {
  const owner = "normal-workspace";
  const path = "a/".repeat(2033) + "a.txt";
  const { result, unmount } = renderHook(() => useStageTabs(owner));
  act(() => result.current.open({ kind: "board", projectId: "p" }));
  act(() => result.current.pin(result.current.active!));
  act(() => result.current.open({ kind: "file", owner, ref: { path } }));
  expect(result.current.active!.length).toBeGreaterThan(4096);
  unmount();
  const restored = renderHook(() => useStageTabs(owner));
  expect(restored.result.current.tabs.some((tab) => tab.pinned && tab.kind === "board")).toBe(true);
  expect(restored.result.current.selection).toMatchObject({ kind: "file", owner, ref: { path } });
});

it("skips unsupported saved tabs without dropping other devices or workspaces", () => {
  localStorage.setItem(
    "agent-team.stage.tabs.v1",
    JSON.stringify({
      pins: [{ kind: "newer-type" }, { kind: "devices" }],
      groups: [["a", { tabs: [{ kind: "tasks" }, { kind: "file", ref: {} }] }]],
    }),
  );
  const restored = renderHook(() => useStageTabs("a"));
  expect(restored.result.current.tabs).toMatchObject([
    { kind: "devices", pinned: true },
    { kind: "tasks" },
  ]);
});
