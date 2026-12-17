import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { ExtractImagesDialog } from "../src/workspace/ExtractImagesDialog";

type Destination = { id: string; label: string; connected: boolean };

const dest = (over: Partial<Destination> = {}): Destination => ({
  id: "desk",
  label: "Desktop",
  connected: true,
  ...over,
});

const defaults = {
  source: "Laptop",
  file: "docs/manual.pdf",
  size: 2048,
  destinations: [dest(), dest({ id: "pad", label: "Tablet" })],
};

const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: "Extract images" });
const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });
const checkbox = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });

function open(over: Partial<ComponentProps<typeof ExtractImagesDialog>> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  const ui = render(
    <ExtractImagesDialog {...defaults} onConfirm={onConfirm} onClose={onClose} {...over} />,
  );
  return { ...ui, onConfirm, onClose };
}

afterEach(cleanup);

describe("ExtractImagesDialog", () => {
  it("shows the file, its size and the source, with nothing picked", () => {
    open();
    expect(screen.getByText("docs/manual.pdf")).toBeTruthy();
    expect(screen.getByText(/2\.0 KB/)).toBeTruthy();
    expect(screen.getByText("Laptop")).toBeTruthy();
    expect(screen.getByText(/The model never receives these images/)).toBeTruthy();
    for (const r of screen.getAllByRole<HTMLInputElement>("radio")) expect(r.checked).toBe(false);
    expect(checkbox(/reading and transferring/).checked).toBe(false);
    expect(checkbox(/receive it and extract/).checked).toBe(false);
    expect(confirm().disabled).toBe(true);
  });

  it("confirms with the picked device only after both consents, and stays open", () => {
    const { onConfirm, onClose } = open();
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(radio("Tablet"));
    expect(confirm().disabled).toBe(true);
    fireEvent.click(checkbox(/reading and transferring/));
    expect(confirm().disabled).toBe(true);
    fireEvent.click(checkbox(/receive it and extract/));
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());
    expect(onConfirm).toHaveBeenCalledWith("pad");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers only online devices and reports when none is online", () => {
    open({ destinations: [dest({ connected: false })] });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("No online devices.");
    expect(confirm().disabled).toBe(true);
  });

  it("appends the id to duplicate device labels", () => {
    open({ destinations: [dest(), dest({ id: "b", label: "Desktop" })] });
    expect(radio("Desktop (desk)")).toBeTruthy();
    expect(radio("Desktop (b)")).toBeTruthy();
  });

  it("keeps a picked device that goes offline, never switches it, and needs a new pick", () => {
    const { rerender, onConfirm } = open();
    fireEvent.click(radio("Tablet"));
    fireEvent.click(checkbox(/reading and transferring/));
    fireEvent.click(checkbox(/receive it and extract/));
    rerender(
      <ExtractImagesDialog
        {...defaults}
        onConfirm={onConfirm}
        onClose={() => {}}
        destinations={[dest(), dest({ id: "pad", label: "Tablet", connected: false })]}
      />,
    );
    const stale = screen.getByRole<HTMLInputElement>("radio", { name: "Tablet · unavailable" });
    expect(stale.checked).toBe(true);
    expect(stale.disabled).toBe(true);
    expect(radio("Desktop").checked).toBe(false);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(radio("Desktop"));
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());
    expect(onConfirm).toHaveBeenCalledWith("desk");
  });

  it("keeps a pick whose device vanished and blocks confirming", () => {
    const { rerender, onConfirm } = open();
    fireEvent.click(radio("Tablet"));
    fireEvent.click(checkbox(/reading and transferring/));
    fireEvent.click(checkbox(/receive it and extract/));
    rerender(
      <ExtractImagesDialog
        {...defaults}
        onConfirm={onConfirm}
        onClose={() => {}}
        destinations={[dest()]}
      />,
    );
    const stale = screen.getByRole<HTMLInputElement>("radio", { name: "pad · unavailable" });
    expect(stale.checked).toBe(true);
    expect(stale.disabled).toBe(true);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("closes on Cancel, Escape and the overlay", () => {
    const onClose = vi.fn();
    const mk = () =>
      render(<ExtractImagesDialog {...defaults} onConfirm={() => {}} onClose={onClose} />);
    mk();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    mk();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    cleanup();
    const view = mk();
    fireEvent.mouseDown(view.container.querySelector(".dialog-overlay")!);
    fireEvent.click(view.container.querySelector(".dialog-overlay")!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
