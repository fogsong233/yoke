import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DevicePicker } from "../src/devices/DevicePicker";

type Host = Parameters<typeof DevicePicker>[0]["hosts"][number];

const host = (over: Partial<Host> = {}): Host => ({
  id: "left",
  label: "Desktop",
  connected: true,
  shares: [
    { id: "repo", label: "/repo", version: "1" },
    { id: "data", label: "/data", version: "2" },
  ],
  ...over,
});

afterEach(cleanup);

it("lists a device's shared folders, marks them read-only, and reports the pick", () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(<DevicePicker hosts={[host()]} onClose={onClose} onSelect={onSelect} />);
  expect(screen.getByText("Devices")).toBeTruthy();
  expect(screen.getByText("Desktop")).toBeTruthy();
  expect(screen.getAllByText("read-only").length).toBe(2);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("/data"));
  expect(onSelect).toHaveBeenCalledWith("left", "data", "2");
  expect(onClose).not.toHaveBeenCalled();
});

it("disambiguates duplicate device names with their ids", () => {
  render(
    <DevicePicker
      hosts={[
        host({ id: "a", label: "Mac", shares: [] }),
        host({ id: "b", label: "Mac", shares: [] }),
        host({ id: "c", label: "Linux", shares: [] }),
      ]}
      onClose={() => {}}
      onSelect={() => {}}
    />,
  );
  expect(screen.getByText("Mac (a)")).toBeTruthy();
  expect(screen.getByText("Mac (b)")).toBeTruthy();
  expect(screen.getByText("Linux")).toBeTruthy();
});

it("says so when there are no devices", () => {
  render(<DevicePicker hosts={[]} onClose={() => {}} onSelect={() => {}} />);
  expect(screen.getByText("No devices found.")).toBeTruthy();
  expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
});

it("says when a device is offline, too old to share, or shares nothing", () => {
  const hosts = [
    host({ id: "off", label: "Off", connected: false }),
    host({ id: "old", label: "Old", shares: undefined }),
    host({ id: "none", label: "None", shares: [] }),
  ];
  render(<DevicePicker hosts={hosts} onClose={() => {}} onSelect={() => {}} />);
  expect(screen.getByText("This device is offline.")).toBeTruthy();
  expect(screen.getByText("Update this device to share folders.")).toBeTruthy();
  expect(screen.getByText("No folders shared on this device yet.")).toBeTruthy();
  expect(screen.queryByText("read-only")).toBeNull();
});

it("closes on the overlay, the Close button, or Escape, but not on inner clicks", () => {
  const setup = () => {
    const onClose = vi.fn();
    const view = render(<DevicePicker hosts={[host()]} onClose={onClose} onSelect={() => {}} />);
    return { onClose, view };
  };
  let s = setup();
  fireEvent.click(s.view.container.querySelector(".dialog-title")!);
  expect(s.onClose).not.toHaveBeenCalled();
  fireEvent.mouseDown(s.view.container.querySelector(".dialog-overlay")!);
  fireEvent.click(s.view.container.querySelector(".dialog-overlay")!);
  expect(s.onClose).toHaveBeenCalledTimes(1);
  cleanup();
  s = setup();
  fireEvent.click(screen.getByText("Close"));
  expect(s.onClose).toHaveBeenCalledTimes(1);
  cleanup();
  s = setup();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(s.onClose).toHaveBeenCalledTimes(1);
});

it("redraws when devices switch or drop offline and keeps the callback accurate", () => {
  const onSelect = vi.fn();
  const view = render(<DevicePicker hosts={[host()]} onClose={() => {}} onSelect={onSelect} />);
  expect(screen.getByText("/repo")).toBeTruthy();
  view.rerender(
    <DevicePicker
      hosts={[host({ id: "left", label: "Desktop", connected: false })]}
      onClose={() => {}}
      onSelect={onSelect}
    />,
  );
  expect(screen.queryByText("/repo")).toBeNull();
  expect(screen.getByText("This device is offline.")).toBeTruthy();
  view.rerender(
    <DevicePicker
      hosts={[
        host({ id: "right", label: "Laptop", shares: [{ id: "y", label: "/y", version: "9" }] }),
      ]}
      onClose={() => {}}
      onSelect={onSelect}
    />,
  );
  fireEvent.click(screen.getByText("/y"));
  expect(onSelect).toHaveBeenCalledWith("right", "y", "9");
});
