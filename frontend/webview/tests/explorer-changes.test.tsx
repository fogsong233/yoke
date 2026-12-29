import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Changes } from "../src/panels/ChangesView";
import { ChangesTree, useChangesView } from "../src/panels/ChangesTree";
import { useTreeState } from "../src/panels/TreeProvider";

const changes: Changes = {
  top: "/repo",
  branch: "feature",
  base: "main",
  against: "HEAD",
  truncated: false,
  files: [
    { path: "src/ui/shell/Layout.tsx", status: "modified", added: 8, removed: 3 },
    { path: "README.md", status: "added", added: 2, removed: 0 },
  ],
};

it("compacts change folders, keeps the branch totals, and switches to a flat list", () => {
  const open = vi.fn();
  window.localStorage.clear();
  function Harness() {
    const view = useChangesView();
    const state = useTreeState("ws=a", changes.top);
    return (
      <>
        <button onClick={view.toggle}>{view.mode === "tree" ? "List" : "Tree"}</button>
        <ChangesTree changes={changes} mode={view.mode} onOpen={open} state={state} />
      </>
    );
  }
  render(<Harness />);
  expect(screen.getByText("feature")).toBeTruthy();
  expect(screen.getByText("+10")).toBeTruthy();
  expect(screen.getAllByText("−3")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "src/ui/shell" }));
  expect(screen.queryByText("Layout.tsx")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByRole("group", { name: "Changes list" })).toBeTruthy();
  fireEvent.click(screen.getByText("Layout.tsx"));
  expect(open).toHaveBeenCalledWith(changes.files[0]);
  fireEvent.click(screen.getByRole("button", { name: "Tree" }));
  expect(screen.queryByText("Layout.tsx")).toBeNull();
});
