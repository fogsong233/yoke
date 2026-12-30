import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Icon as PanelIcon } from "../src/panels/Icon";
import { Tool } from "../src/ui/Tool";
import { ICONS, Icon } from "../src/ui/icons";

it("keeps panels and toolbar actions visually distinct but uses the same glyphs at both sizes", () => {
  const names = [
    "projectTree",
    "folder",
    "sessions",
    "branch",
    "layout",
    "sidebar",
    "device",
    "settings",
    "addAgent",
    "archive",
    "unarchive",
  ] as const;
  expect(new Set(names.map((name) => ICONS[name])).size).toBe(names.length);
  for (const name of names) {
    const { container } = render(
      <>
        <Tool label={name} icon={name} />
        <PanelIcon name={name} />
      </>,
    );
    const button = screen.getByRole("button", { name });
    const panel = container.querySelector("svg.icon");
    expect(button.querySelector("svg")?.getAttribute("width")).toBe("15");
    expect(panel?.getAttribute("width")).toBe("14");
    expect(button.querySelector("path")?.getAttribute("d")).toBe(ICONS[name]);
    expect(panel?.querySelector("path")?.getAttribute("d")).toBe(ICONS[name]);
  }
});

it("falls back to a file for an unrecognized action", () => {
  const { container } = render(<Icon name="constructor" />);
  expect(container.querySelector("path")?.getAttribute("d")).toBe(ICONS.file);
});
