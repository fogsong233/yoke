import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StartPage } from "../src/workspace/StartPage";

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
