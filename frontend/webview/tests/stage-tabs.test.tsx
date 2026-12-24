import { fireEvent, render, screen, within } from "@testing-library/react";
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
