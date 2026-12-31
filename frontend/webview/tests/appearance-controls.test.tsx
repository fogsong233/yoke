import { CodeView } from "../src/panels/FilesPanel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Appearance } from "../src/workspace/Appearance";
import {
  appearanceKey,
  defaultSizes,
  defaults,
  derivePalette,
  legible,
  lineHeight,
  readDisplay,
} from "../src/ui/appearance";
import { setColorMode, startColorMode } from "../src/ui/colorMode";
import { t } from "../src/i18n";

afterEach(() => {
  cleanup();
  localStorage.clear();
  startColorMode()();
});
it("persists five independent type sizes and uses the same row height for source and gutters", () => {
  setColorMode("dark");
  render(<Appearance />);
  const roles = ["fontUi", "fontChat", "fontList", "fontCode", "fontHint"] as const;
  for (const [i, key] of roles.entries())
    fireEvent.change(screen.getByRole("slider", { name: t(key) }), {
      target: { value: String(i + 12) },
    });
  expect(readDisplay().fonts).toEqual({ ui: 12, chat: 13, list: 14, code: 15, hint: 16 });
  const root = document.documentElement.style;
  expect(root.getPropertyValue("--code-line-height")).toBe(lineHeight(15) + "px");
  expect(root.getPropertyValue("--fs-list")).toBe("14px");
  fireEvent.click(screen.getByRole("button", { name: t("fontReset") }));
  expect(readDisplay().fonts).toEqual(defaultSizes);
});
it("derives readable colors in both modes and keeps manual overrides local to the active palette", () => {
  for (const mode of ["dark", "light"] as const) {
    for (const seed of ["#000000", "#ffffff", "#ff0000", "#77f3bc", "#104be1", defaults[mode].seed])
      expect(legible(mode, derivePalette(mode, seed)), mode + seed).toBe(true);
  }
  setColorMode("dark");
  render(<Appearance />);
  const change = (role: "seedColor" | "panelColor", value: string) =>
    fireEvent.change(screen.getByLabelText(t(role)), { target: { value } });
  change("seedColor", "#b3eaff");
  const original = derivePalette("dark", "#b3eaff");
  expect(readDisplay().dark).toEqual(original);
  change("panelColor", "#ffffff");
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(readDisplay().dark).toEqual(original);
  change("panelColor", "#010203");
  expect(readDisplay().dark).toEqual({ ...original, panel: "#010203" });
  fireEvent.click(screen.getByRole("button", { name: t("light") }));
  expect(document.documentElement.style.getPropertyValue("--bg-sidebar")).toBe("");
  expect(readDisplay().dark?.panel).toBe("#010203");
});
it("recovers invalid fields without dropping valid settings", () => {
  localStorage.setItem(
    appearanceKey,
    JSON.stringify({
      fonts: { code: 23, list: 70 },
      dark: { ...defaults.dark, surface: "#ffffff" },
    }),
  );
  expect(readDisplay()).toEqual({ fonts: { ...defaultSizes, code: 23 } });
});

it("keeps the visible source line when the code font changes", () => {
  const { container } = render(
    <>
      <Appearance />
      <CodeView content={"row\n".repeat(100)} lang={null} target={{ path: "test.txt", line: 8 }} />
    </>,
  );
  const scroller = container.querySelector(".code-view")!;
  expect(scroller.scrollTop).toBe(4 * 18);
  scroller.scrollTop = 24 * 18;
  fireEvent.change(screen.getByRole("slider", { name: t("fontCode") }), {
    target: { value: "16" },
  });
  expect(scroller.scrollTop).toBe(24 * 24);
});
