import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { CreateWorkspaceDialog } from "../src/workspace/dialogs";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
const hosts = [
  { id: "left", type: "local" as const, label: "Desktop", connected: true },
  { id: "right", type: "remote" as const, label: "WSL", connected: true },
  { id: "away", type: "remote" as const, label: "Away", connected: false },
];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("resolves identical paths and ignores late completions from another device", async () => {
  const list = vi.fn(),
    create = vi.fn();
  render(
    <CreateWorkspaceDialog
      hosts={hosts}
      onClose={() => {}}
      onCreate={create}
      onListDirs={list}
      dirSuggestions={{ hostId: "left", prefix: "/repo", dirs: ["/repo/wrong"] }}
      projectFolders={[{ hostId: "left", cwd: "/repo" }]}
    />,
  );
  fireEvent.change(screen.getByLabelText("Device"), { target: { value: "right" } });
  expect(screen.getByText<HTMLOptionElement>(/Away/).disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("~/workspace/..."), { target: { value: "/repo" } });
  await vi.waitFor(() => expect(list).toHaveBeenCalledWith("/repo", "right"));
  expect(screen.queryByText("/repo/wrong")).toBeNull();
  fireEvent.click(screen.getByText("Create"));
  expect(create).toHaveBeenCalledWith("repo", "/repo", "right", undefined);
});
it.each([true, false])(
  "warns only for the selected device's active folder without blocking creation (project %s)",
  (projectOnly) => {
    const create = vi.fn();
    const busy = {
      id: "a",
      name: "Alice",
      model: "claude",
      avatar: "A",
      color: "#444",
      isDefault: true,
      busy: true,
    };
    render(
      <CreateWorkspaceDialog
        hosts={hosts}
        onClose={() => {}}
        onListDirs={() => {}}
        onCreate={create}
        projectOnly={projectOnly}
        initialPath="/repo"
        dirSuggestions={{ prefix: "", dirs: [] }}
        workspaces={[{ hostId: "left", cwd: "/repo", id: "left-1", name: "Paper", agents: [busy] }]}
      />,
    );
    const hint = () => document.querySelector(".dialog .folder-activity")?.textContent;
    expect(hint()).toContain("Paper");
    const path = screen.getByPlaceholderText("~/workspace/...");
    fireEvent.change(path, { target: { value: "/repo/another" } });
    expect(hint()).toBeUndefined();
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "right" } });
    fireEvent.change(path, { target: { value: "/repo" } });
    expect(hint()).toBeUndefined();
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "left" } });
    fireEvent.change(path, { target: { value: "/repo/" } });
    expect(hint()).toContain("Paper");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Next" } });
    fireEvent.click(screen.getByText("Create"));
    expect(create).toHaveBeenCalledWith("Next", "/repo/", "left", undefined);
  },
);

it("keeps login at the center and saves project defaults to the chosen node", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(Response.json({ version: "1", groups: [] })));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      hosts={hosts}
      models={[{ id: "m", label: "M", backend: "codex" }]}
      onClose={() => {}}
    />,
  );
  await screen.findByLabelText(/Archive idle/);
  expect(screen.queryByText("Accounts")).toBeNull();
  fireEvent.change(screen.getByLabelText("Configuration"), { target: { value: "right" } });
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "m" } });
  expect(screen.queryByText("Login")).toBeNull();
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Saved");
  expect(fetch.mock.calls.at(-1)).toMatchObject(["api/settings?host=right", { method: "PATCH" }]);
});

const models = [{ id: "m", label: "Model", backend: "codex" as const }];
const snapshot = () => Response.json({ version: "1", groups: [] });
it("disables creation without an executor and selects the first registered device", () => {
  const create = vi.fn();
  const dialog = (devices: typeof hosts) => (
    <CreateWorkspaceDialog
      hosts={devices}
      onCreate={create}
      onClose={() => {}}
      onListDirs={() => {}}
      dirSuggestions={{ prefix: "", dirs: [] }}
    />
  );
  const view = render(dialog([]));
  const button = screen.getByText<HTMLButtonElement>("Create");
  fireEvent.click(button);
  expect(create).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);
  view.rerender(dialog([hosts[1]]));
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(create).toHaveBeenCalledWith("~", "~/", "right", undefined);
});
it("offers browser preferences but no device settings on an empty center", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(snapshot()));
  render(<SettingsDialog hosts={[]} models={models} onClose={() => {}} />);
  await screen.findByLabelText(/Archive idle/);
  expect(screen.queryByLabelText("Model")).toBeNull();
  expect(screen.queryByText("Providers")).toBeNull();
  expect(screen.getByText("Appearance")).toBeTruthy();
});
it.each(["disconnect", "timeout"])(
  "keeps a draft on %s and ignores a late save response",
  async (reason) => {
    let respond!: (res: Response) => void;
    const patch = new Promise<Response>((r) => {
      respond = r;
    });
    const fetch = vi.fn((_url: string, opts: RequestInit) =>
      opts.method === "GET" ? Promise.resolve(snapshot()) : patch,
    );
    vi.stubGlobal("fetch", fetch);
    const close = vi.fn();
    const dialog = (connected: boolean) => (
      <SettingsDialog hosts={[{ ...hosts[1], connected }]} models={models} onClose={close} />
    );
    const view = render(dialog(true));
    await screen.findByLabelText(/Archive idle/);
    fireEvent.change(screen.getByLabelText("Configuration"), { target: { value: "right" } });
    fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "m" } });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByText("Save changes"));
      expect(screen.getByText(/Saving/)).toBeTruthy();
      if (reason === "disconnect") view.rerender(dialog(false));
      else await act(() => vi.advanceTimersByTimeAsync(20000));
    } finally {
      vi.useRealTimers();
    }
    expect((await screen.findByRole("alert")).textContent).toMatch(/unknown.*reload/i);
    await act(async () => {
      respond(snapshot());
      await patch;
    });
    view.rerender(dialog(true));
    await vi.waitFor(() => expect(screen.queryByText(/Saving/)).toBeNull());
    expect(screen.getByLabelText<HTMLSelectElement>("Model").value).toBe("m");
    expect(screen.getByLabelText<HTMLSelectElement>("Configuration").disabled).toBe(false);
    expect(screen.getByText<HTMLButtonElement>("Save changes").disabled).toBe(true);
    expect(fetch.mock.calls.filter(([, opts]) => opts.method === "PATCH")).toHaveLength(1);
    vi.stubGlobal("confirm", () => true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  },
);

it("keeps an unavailable device visible while a create dialog reconnects", () => {
  const create = vi.fn();
  const dialog = (devices: typeof hosts) => (
    <CreateWorkspaceDialog
      hosts={devices}
      onClose={() => {}}
      onCreate={create}
      onListDirs={() => {}}
      dirSuggestions={{ prefix: "", dirs: [] }}
      initialPath="/repo"
      initialHost="right"
    />
  );
  const view = render(dialog(hosts));
  const select = screen.getByLabelText<HTMLSelectElement>("Device");
  view.rerender(dialog([hosts[0]]));
  expect(select.value).toBe("right");
  expect(select.selectedOptions[0].disabled).toBe(true);
  expect(screen.getByText<HTMLButtonElement>("Create").disabled).toBe(true);
  view.rerender(dialog(hosts));
  fireEvent.click(screen.getByText("Create"));
  expect(create).toHaveBeenCalledWith("repo", "/repo", "right", undefined);
});

it("never labels a disconnected device draft as Center", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(snapshot()));
  const dialog = (devices: typeof hosts) => (
    <SettingsDialog hosts={devices} models={models} onClose={() => {}} />
  );
  const view = render(dialog(hosts));
  const archive = await screen.findByLabelText(/Archive idle/);
  expect(archive.closest(".settings-group")?.getAttribute("data-surface")).toBe("smooth");
  const select = screen.getByLabelText<HTMLSelectElement>("Configuration");
  fireEvent.change(select, { target: { value: "right" } });
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "m" } });
  view.rerender(dialog([hosts[0]]));
  expect(select.value).toBe("right");
  expect(select.selectedOptions[0].disabled).toBe(true);
  expect(screen.getByText<HTMLButtonElement>("Save changes").disabled).toBe(true);
  view.rerender(dialog(hosts));
  expect(screen.getByLabelText<HTMLSelectElement>("Model").value).toBe("m");
  expect(select.value).toBe("right");
});

it("uses the first online device without exposing center settings or Login", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(snapshot()));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      hosts={[hosts[2], hosts[1], hosts[0]]}
      centerSettings={false}
      models={models}
      onClose={() => {}}
    />,
  );
  const select = screen.getByLabelText<HTMLSelectElement>("Configuration");
  expect(select.value).toBe("right");
  await screen.findByLabelText("Model");
  const logout = screen.getByRole("button", { name: "Sign out" }).closest("form")!;
  expect(logout.method).toBe("post");
  expect(logout.getAttribute("action")).toBe("/logout");
  expect(screen.queryByText("Center")).toBeNull();
  expect(screen.queryByText("Login")).toBeNull();
  expect(screen.queryByLabelText(/Archive idle/)).toBeNull();
  expect(fetch.mock.calls[0][0]).toBe("api/settings?host=right");
  fireEvent.change(select, { target: { value: "left" } });
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "m" } });
  fireEvent.click(screen.getByText("Appearance"));
  expect(screen.getByLabelText("Theme")).toBeTruthy();
  fireEvent.click(screen.getByText("General"));
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Saved");
  expect(fetch.mock.calls[2]).toMatchObject(["api/settings?host=left", { method: "PATCH" }]);
  expect(fetch.mock.calls.every(([url]) => typeof url === "string" && url.includes("?host="))).toBe(
    true,
  );
});
it("keeps only local Appearance when no device is online, and offers newly connected devices", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(snapshot()));
  vi.stubGlobal("fetch", fetch);
  const view = (devices: typeof hosts) => (
    <SettingsDialog hosts={devices} centerSettings={false} models={models} onClose={() => {}} />
  );
  const { rerender } = render(view([]));
  for (const devices of [[], [hosts[2]]]) {
    rerender(view(devices));
    expect(screen.queryByLabelText("Configuration")).toBeNull();
    expect(screen.getByLabelText("Theme")).toBeTruthy();
    expect(screen.queryByText("Login")).toBeNull();
    expect(screen.queryByText("Save changes")).toBeNull();
    expect(screen.queryByText("General")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  }
  rerender(view(hosts));
  expect(screen.getByLabelText<HTMLSelectElement>("Configuration").value).toBe("left");
  fireEvent.click(screen.getByText("General"));
  await screen.findByLabelText("Model");
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe("api/settings?host=left");
});

it("never relabels an unsaved remote setting when the last online device disappears", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(snapshot()));
  vi.stubGlobal("fetch", fetch);
  const dialog = (devices: typeof hosts) => (
    <SettingsDialog hosts={devices} centerSettings={false} models={models} onClose={() => {}} />
  );
  const view = render(dialog([hosts[1]]));
  fireEvent.change(await screen.findByLabelText("Model"), { target: { value: "m" } });
  view.rerender(dialog([]));
  expect(screen.queryByLabelText("Configuration")).toBeNull();
  expect(screen.getByLabelText("Theme")).toBeTruthy();
  view.rerender(dialog([hosts[0]]));
  expect(screen.getByLabelText<HTMLSelectElement>("Configuration").value).toBe("right");
  expect(screen.getByText<HTMLButtonElement>("Save changes").disabled).toBe(true);
  view.rerender(dialog(hosts));
  expect(screen.getByLabelText<HTMLSelectElement>("Model").value).toBe("m");
  expect(fetch).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("Save changes"));
  await screen.findByText("Saved");
  expect(fetch.mock.calls[1]).toMatchObject(["api/settings?host=right", { method: "PATCH" }]);
});
