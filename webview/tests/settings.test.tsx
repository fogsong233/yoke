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
