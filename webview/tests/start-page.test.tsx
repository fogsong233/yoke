import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StartDialog, StartPage } from "../src/workspace/StartPage";
import { render as renderExpressive } from "./renderExpressive";
import { TaskDialog } from "../src/workspace/TaskDialog";
import { CreateWorkspaceDialog } from "../src/workspace/dialogs";

describe("StartPage", () => {
  it("offers New conversation and New project, calling each callback", () => {
    const onTask = vi.fn();
    const onProject = vi.fn();
    render(<StartPage onTask={onTask} onProject={onProject} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: /New conversation/ }));
    expect(onTask).toHaveBeenCalledTimes(1);
    expect(onProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /New project/ }));
    expect(onProject).toHaveBeenCalledTimes(1);
    expect(onTask).toHaveBeenCalledTimes(1);
  });

  it("says what each entry is for", () => {
    const { container } = render(
      <StartPage onTask={() => {}} onProject={() => {}} disabled={false} />,
    );
    expect(container.querySelectorAll(".start-entry").length).toBe(2);
    expect(container.textContent).toContain("New conversation");
    expect(container.textContent).toContain("temporary");
    expect(container.textContent).toContain("New project");
    expect(container.textContent).toContain("Agents");
    expect(container.querySelector(".start-entry:first-child")?.textContent).toContain(
      "temporary task",
    );
    expect(container.querySelector(".start-entry:last-child")?.textContent).toMatch(
      /Leader.*Worker tasks/,
    );
  });

  it("disables both entries", () => {
    const onTask = vi.fn();
    const onProject = vi.fn();
    render(<StartPage onTask={onTask} onProject={onProject} disabled />);
    const buttons = screen.getAllByRole<HTMLButtonElement>("button");
    expect(buttons.map((b) => b.disabled)).toEqual([true, true]);
    for (const b of buttons) fireEvent.click(b);
    expect(onTask).not.toHaveBeenCalled();
    expect(onProject).not.toHaveBeenCalled();
  });
});

describe("Bloom creation", () => {
  it("opens both actions from the sheet and keeps keyboard focus inside it", () => {
    const onClose = vi.fn();
    const onTask = vi.fn();
    const onProject = vi.fn();
    const { getByRole, queryByText } = renderExpressive(
      <StartDialog expressive onClose={onClose}>
        <StartPage expressive disabled={false} onProject={onProject} onTask={onTask} />
      </StartDialog>,
    );
    const dialog = getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    expect(queryByText("Cancel")).toBeNull();
    const task = getByRole("button", { name: /New conversation/ });
    const project = getByRole("button", { name: /New project/ });
    for (const button of [task, project]) {
      expect(button.querySelector('svg.bloom-icon[aria-hidden="true"] path[d]')).not.toBeNull();
      fireEvent.click(button);
    }
    expect(onTask).toHaveBeenCalledOnce();
    expect(onProject).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    project.focus();
    fireEvent.keyDown(project, { key: "Tab" });
    const close = getByRole("button", { name: "Close Create" });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps the classic cancel action and focus", () => {
    const onClose = vi.fn();
    render(
      <StartDialog onClose={onClose}>
        <StartPage disabled={false} onProject={vi.fn()} onTask={vi.fn()} />
      </StartDialog>,
    );
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("groups the creation fields without styling worker and folder forms", () => {
    const task = { hosts: [], models: [], connected: true, onClose: vi.fn() };
    const project = {
      hosts: [],
      onListDirs: vi.fn(),
      dirSuggestions: { prefix: "", dirs: [] },
      onCreate: vi.fn(),
      onClose: vi.fn(),
    };
    const { container, rerender } = renderExpressive(<TaskDialog {...task} />);
    expect(container.querySelectorAll(".start-form .dialog-field")).toHaveLength(3);
    rerender(<TaskDialog {...task} worker />);
    expect(container.querySelector(".start-form")).toBeNull();
    rerender(<CreateWorkspaceDialog {...project} projectOnly />);
    expect(container.querySelector(".start-form .path-field input")).not.toBeNull();
    rerender(<CreateWorkspaceDialog {...project} />);
    expect(container.querySelector(".start-form")).toBeNull();
  });
});
