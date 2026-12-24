import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
import { trimmedHtml } from "../src/dev/debugSnapshot";

const data = {
  version: "v1",
  groups: [
    { section: "workspace", values: { archive_after_days: 14 } },
    { section: "cursor", values: { api_key: true } },
    { section: "projects", values: { model: "one", effort: "high" } },
  ],
};
function open() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(data));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      models={[
        { id: "one", backend: "codex", label: "One", effortLevels: ["high"] },
        { id: "two", backend: "claude", label: "Two" },
      ]}
      onClose={() => {}}
    />,
  );
  return fetch;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("only shows native Android settings inside the injected app and invokes the bridge", async () => {
  open();
  await screen.findByLabelText("Model");
  expect(screen.queryByRole("region", { name: "Local Android node" })).toBeNull();
  cleanup();
  const openSettings = vi.fn(() => Promise.resolve(true));
  const getStatus = vi.fn(() => Promise.resolve({ center: { label: "已在线" }, busy: true }));
  vi.stubGlobal("__ARTEAM_LOCAL_NODE__", {
    hostId: "android",
    postMessage: vi.fn(),
    onMessage: () => () => {},
    openSettings,
    getStatus,
  });
  open();
  expect(screen.getByRole("region", { name: "Local Android node" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Open native settings" }));
  expect(openSettings).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText("已在线 · Task running");
  expect(getStatus).toHaveBeenCalledOnce();
});
it("renders startLogin actions even when only startLogin is injected and handles errors", async () => {
  const startLogin = vi
    .fn<(mode: "chatgpt" | "device" | "device-auth") => Promise<boolean | void>>()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("Bridge unavailable"));
  vi.stubGlobal("__ARTEAM_LOCAL_NODE__", {
    hostId: "android",
    startLogin,
  });
  open();
  expect(screen.getByRole("region", { name: "Local Android node" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Open native settings" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Check status" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Sign in with ChatGPT" }));
  expect((await screen.findByRole("status")).textContent).toBe("Opened ChatGPT sign-in.");
  expect(startLogin).toHaveBeenNthCalledWith(1, "chatgpt");

  fireEvent.click(screen.getByRole("button", { name: "Sign in with a device code" }));
  expect((await screen.findByRole("status")).textContent).toBe("Started device code sign-in.");
  expect(startLogin).toHaveBeenNthCalledWith(2, "device");

  fireEvent.click(screen.getByRole("button", { name: "Sign in with ChatGPT" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not start ChatGPT sign-in.");
  expect(screen.queryByRole("status")).toBeNull();
  expect(startLogin).toHaveBeenNthCalledWith(3, "chatgpt");

  fireEvent.click(screen.getByRole("button", { name: "Sign in with a device code" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not start device code sign-in.",
  );
  expect(startLogin).toHaveBeenNthCalledWith(4, "device");
});

it("keeps Android status and only offers supported settings for a Codex-only device", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(data));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("__ARTEAM_LOCAL_NODE__", {
    hostId: "phone",
    getStatus: () => ({
      center: { label: "已连接" },
      permissions: { projection: true },
      secret: "never-display",
    }),
  });
  render(
    <SettingsDialog
      centerSettings={false}
      hosts={[{ id: "phone", type: "remote", label: "Android", connected: true, codexOnly: true }]}
      models={[
        { id: "one", backend: "codex", label: "One", effortLevels: ["low", "high"] },
        { id: "two", backend: "claude", label: "Two" },
      ]}
      onClose={vi.fn()}
    />,
  );
  await screen.findByRole("option", { name: "One" });
  expect(screen.queryByRole("option", { name: "Two" })).toBeNull();
  for (const name of ["Providers", "Accounts", "Browser"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText("已连接 · Sharing");
  expect(screen.queryByText(/never-display/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Reasoning effort"), { target: { value: "low" } });
  fetch.mockResolvedValueOnce(Response.json(data));
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Saved");
  expect(fetch.mock.calls[1][0]).toBe("api/settings?host=phone");
  expect(fetch.mock.calls[1][1]?.body).toBe(
    JSON.stringify({
      version: "v1",
      changes: [{ section: "projects", values: { effort: "low" } }],
    }),
  );
});
it("saves only edits across tabs, resets incompatible effort and hides secrets from snapshots", async () => {
  const fetch = open();
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "two" } });
  expect(screen.queryByLabelText("Reasoning effort")).toBeNull();
  fireEvent.click(screen.getByText("Providers"));
  const key = screen.getByLabelText<HTMLInputElement>("Cursor API key");
  expect(key.value).toBe("");
  fireEvent.change(key, { target: { value: "private-key" } });
  expect(trimmedHtml()).not.toContain("private-key");
  fireEvent.change(key, { target: { value: "" } });
  fetch.mockResolvedValueOnce(Response.json(data));
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Saved");
  expect(fetch.mock.calls[1][1]?.method).toBe("PATCH");
  const body = fetch.mock.calls[1][1]?.body;
  if (typeof body !== "string") throw new Error("Expected JSON");
  expect(JSON.parse(body)).toEqual({
    version: "v1",
    changes: [{ section: "projects", values: { model: "two", effort: null } }],
  });
});
it("keeps edits on conflict until the user explicitly reloads", async () => {
  const fetch = open();
  const field = await screen.findByLabelText<HTMLInputElement>(/Archive idle/);
  fireEvent.change(field, { target: { value: "0" } });
  fetch.mockResolvedValueOnce(Response.json({ error: "Changed on disk" }, { status: 409 }));
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Changed on disk");
  expect(field.value).toBe("0");
  vi.stubGlobal("confirm", () => true);
  fetch.mockResolvedValueOnce(Response.json(data));
  fireEvent.click(screen.getByText("Reload"));
  expect((await screen.findByLabelText<HTMLInputElement>(/Archive idle/)).value).toBe("14");
});

it("keeps the loaded sheet out of unrelated conversation renders", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(data)),
  );
  const readLabel = vi.fn(() => "One");
  const models = [
    {
      id: "one",
      backend: "codex" as const,
      get label() {
        return readLabel();
      },
    },
  ];
  const onClose = vi.fn();
  const view = (reply: string) => (
    <>
      <p>{reply}</p>
      <SettingsDialog models={models} onClose={onClose} />
    </>
  );
  const { rerender } = render(view("Streaming"));
  await screen.findByRole("option", { name: "One" });
  readLabel.mockClear();
  rerender(view("Streaming the next chunk"));
  expect(readLabel).not.toHaveBeenCalled();
});
