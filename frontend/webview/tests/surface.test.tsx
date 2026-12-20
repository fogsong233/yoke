import { createRef } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Surface } from "../src/ui/Surface";
import css from "../src/ui/surface.css?raw";

afterEach(cleanup);

it("keeps the native element, ref, events and local radii when changing shape", () => {
  const ref = createRef<HTMLButtonElement>();
  const click = vi.fn();
  const button = (shape: "round" | "smooth") => (
    <Surface
      as="button"
      ref={ref}
      type="button"
      shape={shape}
      onClick={click}
      style={{ borderRadius: "24px 24px 7px 24px" }}
    >
      Open
    </Surface>
  );
  const { container, getByRole, rerender } = render(button("smooth"));
  const el = getByRole("button", { name: "Open" });
  expect(container.firstElementChild).toBe(el);
  expect(ref.current).toBe(el);
  expect(el.dataset.surface).toBe("smooth");
  expect(el.style.borderRadius).toBe("24px 24px 7px 24px");
  el.focus();
  rerender(button("round"));
  expect(document.activeElement).toBe(el);
  expect(el.dataset.surface).toBe("round");
  fireEvent.click(el);
  expect(click).toHaveBeenCalledOnce();
});

it("uses a shared superellipse with a radius fallback and an explicit round opt-out", () => {
  const { container } = render(<Surface />);
  expect(container.firstElementChild?.tagName).toBe("DIV");
  expect(container.firstElementChild?.getAttribute("data-surface")).toBe("smooth");
  expect(css).toContain("--surface-curve: superellipse(1.5)");
  expect(css).toContain("corner-shape: var(--surface-curve)");
  expect(css).toContain("border-radius: var(--radius)");
  expect(css).toMatch(/\[data-surface="round"\] \{\s*corner-shape: round/);
});
