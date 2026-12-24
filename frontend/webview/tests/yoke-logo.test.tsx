import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { YokeLogo } from "../src/ui/YokeLogo";

afterEach(cleanup);

it("defaults to a decorative unframed mark following the surface", () => {
  const { container } = render(<YokeLogo />);
  expect(container.firstElementChild?.getAttribute("data-yoke-logo")).toBe("auto");
  expect(screen.queryByRole("img")).toBeNull();
});

it.each(["dark", "light"] as const)("can pin a %s surface or supply a frame", (variant) => {
  const { rerender } = render(<YokeLogo label="Yoke" variant={variant} />);
  const logo = screen.getByRole("img", { name: "Yoke" });
  expect(logo.getAttribute("data-yoke-logo")).toBe(variant);
  rerender(<YokeLogo label="Yoke" variant={variant} framed />);
  expect(logo.getAttribute("data-yoke-logo")).toBe("icon");
});

it("tracks light and dark changes without remounting", () => {
  const root = document.documentElement;
  const { container } = render(<YokeLogo />);
  const logo = container.firstElementChild!;
  try {
    root.dataset.theme = "light";
    expect(getComputedStyle(logo).backgroundImage).toContain("yoke-mark-light.svg");
    root.dataset.theme = "dark";
    expect(getComputedStyle(logo).backgroundImage).toContain("yoke-mark-dark.svg");
  } finally {
    delete root.dataset.theme;
  }
});
