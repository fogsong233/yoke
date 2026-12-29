import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DeviceRegistry } from "../src/devices/DeviceRegistry";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
import { trimmedHtml } from "../src/dev/debugSnapshot";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("silently hides when the server returns 404 (standalone mode)", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("Not found", { status: 404 }));
  vi.stubGlobal("fetch", fetch);

  const { container } = render(<DeviceRegistry />);

  await waitFor(() => {
    expect(container.firstChild).toBeNull();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});

it("renders secret and dynamic devices, creates one-time credentials with copy, and revokes with confirmation", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const initialNodes = [
    { id: "win-test", label: null, source: "secret" as const, createdAt: null, connected: true },
  ];
  const withPhoneNodes = [
    ...initialNodes,
    {
      id: "android-phone",
      label: "Pixel 9",
      source: "dynamic" as const,
      createdAt: 1700000000000,
      connected: false,
    },
  ];

  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ supported: true, nodes: initialNodes }))
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "android-phone",
          label: "Pixel 9",
          token: "one-time-plain-token-value",
          createdAt: 1700000000000,
        },
        { status: 201 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ supported: true, nodes: withPhoneNodes }))
    .mockResolvedValueOnce(Response.json({ id: "android-phone", revoked: true }))
    .mockResolvedValueOnce(Response.json({ supported: true, nodes: initialNodes }));
  vi.stubGlobal("fetch", fetch);

  render(<DeviceRegistry />);

  // Initial list shows Secret device without a revoke button
  expect(await screen.findByText("win-test")).toBeTruthy();
  expect(screen.getByText("Secret")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();

  // Add a dynamic device
  fireEvent.change(screen.getByLabelText("Device ID"), { target: { value: "android-phone" } });
  fireEvent.change(screen.getByLabelText("Label (optional)"), { target: { value: "Pixel 9" } });
  fireEvent.click(screen.getByRole("button", { name: "Add device" }));

  // One-time credentials card appears with URL, ID, Token, warning, and copy action
  const tokenEl = await screen.findByTestId("issued-device-token");
  expect(tokenEl.textContent).toBe("one-time-plain-token-value");
  const pairing = () => screen.queryByRole("img", { name: "Yoke Desktop pairing code" });
  expect(pairing()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show pairing code" }));
  expect(pairing()?.querySelector("path")?.getAttribute("d")?.length).toBeGreaterThan(100);
  expect(pairing()?.outerHTML).not.toContain("one-time-plain-token-value");
  expect(screen.getByText(window.location.origin)).toBeTruthy();
  expect(screen.getByText(/cannot be viewed again after closing/i)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Copy token" }));
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledWith("one-time-plain-token-value");
  });
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();

  // Verify POST payload
  expect(fetch.mock.calls[1][0]).toBe("api/registered-nodes");
  expect(fetch.mock.calls[1][1]?.method).toBe("POST");
  const postBody = fetch.mock.calls[1][1]?.body;
  if (typeof postBody !== "string") throw new Error("Expected JSON");
  expect(JSON.parse(postBody)).toEqual({
    id: "android-phone",
    label: "Pixel 9",
  });

  // Dynamic device appears in list with Revoke button
  expect(await screen.findByText("Dynamic")).toBeTruthy();
  expect(screen.getByText("Pixel 9")).toBeTruthy();

  // Two-step revoke confirmation: first click asks confirmation, cancel does not DELETE
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  expect(screen.getByRole("button", { name: "Confirm revoke" })).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(3);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("button", { name: "Confirm revoke" })).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);

  // Confirm revoke sends DELETE, hides matching credential card, and refreshes list
  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));

  await waitFor(() => {
    expect(screen.queryByText("android-phone")).toBeNull();
  });
  expect(screen.queryByTestId("issued-device-token")).toBeNull();
  expect(pairing()).toBeNull();
  expect(fetch.mock.calls[3][0]).toBe("api/registered-nodes/android-phone");
  expect(fetch.mock.calls[3][1]?.method).toBe("DELETE");
});

it("exposes the Devices tab in managed center SettingsDialog even with no online devices and hides issued tokens from snapshots", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ supported: true, nodes: [] }))
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "tablet-1",
          label: null,
          token: "super-secret-device-token",
          createdAt: 1700000000001,
        },
        { status: 201 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        supported: true,
        nodes: [
          {
            id: "tablet-1",
            label: null,
            source: "dynamic",
            createdAt: 1700000000001,
            connected: false,
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetch);

  render(<SettingsDialog hosts={[]} centerSettings={false} models={[]} onClose={() => {}} />);

  // Devices tab is available even when no execution device is online yet
  fireEvent.click(screen.getByRole("button", { name: "Devices" }));
  await screen.findByText("No devices registered yet.");

  fireEvent.change(screen.getByLabelText("Device ID"), { target: { value: "tablet-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Add device" }));

  await screen.findByTestId("issued-device-token");
  expect(trimmedHtml()).not.toContain("super-secret-device-token");
});
