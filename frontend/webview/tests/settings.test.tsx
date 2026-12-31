import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
import { trimmedHtml } from "../src/dev/debugSnapshot";
import harnessFixture from "../../../wire/tests/harness-settings.json";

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

it("renders a node's ACP settings and submits a structured harness request", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(Response.json(harnessFixture)));
  vi.stubGlobal("fetch", fetch);
  render(<SettingsDialog models={[]} selectedTab="Node" onClose={() => {}} />);
  await screen.findByText("Harnesses");
  expect(screen.getByText("EXISTING_TOKEN")).toBeDefined();
  expect(screen.getByLabelText<HTMLInputElement>("Proxy URL", { selector: "input" }).value).toBe(
    "",
  );
  fireEvent.change(screen.getByLabelText("Arguments (JSON array of strings)"), {
    target: { value: '["acp", "new arg"]' },
  });
  fireEvent.click(
    within(
      screen.getByText("Harnesses").closest("section") ??
        screen.getByText("Harnesses").parentElement!.parentElement!,
    ).getByRole("button", { name: "Save" }),
  );
  const body = fetch.mock.lastCall?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a serialized Harness request");
  expect(JSON.parse(body)).toMatchObject({
    harness: {
      action: "save",
      id: "sample",
      version: "fixture",
      config: { args: ["acp", "new arg"] },
    },
  });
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
  for (const name of ["Node", "Providers", "Accounts", "Browser"])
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

it("edits node runtime, shares, harness proxy 3-state values, and live browser in the Node tab", async () => {
  const initial = {
    version: "v1",
    groups: [
      {
        section: "node",
        values: {
          portable: false,
          idle_reap_sec: 60,
          proxy: true,
          codex_home: "/old/codex",
          pdfimages: null,
          plugin_env_allowlist: "OLD_VAR",
          debug: false,
        },
      },
      { section: "shares", name: "books", values: { label: "Books", path: "/data/books" } },
      {
        section: "harness_proxy",
        values: {
          default: true,
          claude: "http://127.0.0.1:7899/",
          agy: false,
          no_proxy: "internal.local",
        },
      },
      { section: "live_browser", values: { enabled: false } },
    ],
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(initial))
    .mockResolvedValueOnce(Response.json(initial));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      hosts={[{ id: "dev", type: "local", label: "Local", connected: true }]}
      models={[]}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/Archive idle/);
  fireEvent.click(screen.getByRole("button", { name: "Node" }));

  // Boolean defaults are false (not true).
  const portable = screen.getByLabelText<HTMLInputElement>(/Portable workspaces/);
  const debug = screen.getByLabelText<HTMLInputElement>("Enable debug endpoints");
  const liveBrowser = screen.getByLabelText<HTMLInputElement>("Enable live browser streaming");
  expect(portable.checked).toBe(false);
  expect(debug.checked).toBe(false);
  expect(liveBrowser.checked).toBe(false);

  fireEvent.click(portable);
  fireEvent.click(debug);
  fireEvent.change(screen.getByLabelText(/Idle process reclaim/), { target: { value: "0" } });
  const nodeProxyInput = screen.getByLabelText<HTMLInputElement>("HTTP(S) proxy");
  expect(nodeProxyInput.type).toBe("password");
  expect(nodeProxyInput.placeholder).toContain("Configured");
  const nodeProxyClear = within(nodeProxyInput.closest(".settings-field")!).getByRole("button", {
    name: "Clear",
  });
  fireEvent.click(nodeProxyClear);
  expect(nodeProxyInput.disabled).toBe(true);
  expect(nodeProxyInput.placeholder).toBe("Will be cleared");
  fireEvent.click(
    within(nodeProxyInput.closest(".settings-field")!).getByRole("button", { name: "Undo" }),
  );
  expect(nodeProxyInput.disabled).toBe(false);
  fireEvent.click(
    within(nodeProxyInput.closest(".settings-field")!).getByRole("button", { name: "Clear" }),
  );
  fireEvent.change(screen.getByLabelText("Codex home directory"), {
    target: { value: "/custom/codex" },
  });
  fireEvent.change(screen.getByLabelText("pdfimages executable path"), {
    target: { value: "/usr/bin/pdfimages" },
  });
  fireEvent.change(screen.getByLabelText(/Plugin env allowlist/), {
    target: { value: "ALPHA, BETA" },
  });

  // Harness proxy: masked clear, URL -> Direct, Direct -> Inherit, Inherit -> Proxy URL, no_proxy.
  const defaultUrl = screen.getByLabelText<HTMLInputElement>("Default proxy URL");
  expect(defaultUrl.type).toBe("password");
  fireEvent.click(
    within(defaultUrl.closest(".settings-field")!).getByRole("button", { name: "Clear" }),
  );
  expect(defaultUrl.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Claude proxy mode"), { target: { value: "direct" } });
  expect(screen.queryByLabelText("Claude proxy URL")).toBeNull();
  fireEvent.change(screen.getByLabelText("Agy proxy mode"), { target: { value: "inherit" } });
  fireEvent.change(screen.getByLabelText("Codex proxy mode"), { target: { value: "url" } });
  fireEvent.change(screen.getByLabelText("Codex proxy URL"), {
    target: { value: "http://127.0.0.1:8088" },
  });
  fireEvent.change(screen.getByLabelText(/Bypass hosts/), {
    target: { value: "localhost, corp.local" },
  });

  // Live browser toggle on.
  fireEvent.click(liveBrowser);
  fireEvent.change(screen.getByLabelText(/Close idle browser/), { target: { value: "60" } });

  // Shares: invalid ID disables Add; valid ID adds share; remove existing share.
  const newShareInput = screen.getByLabelText("New share ID");
  const addShareBtn = screen.getByRole("button", { name: "Add" });
  fireEvent.change(newShareInput, { target: { value: "bad/id" } });
  expect((addShareBtn as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(newShareInput, { target: { value: "books" } });
  expect((addShareBtn as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(newShareInput, { target: { value: "docs_1" } });
  expect((addShareBtn as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(addShareBtn);

  const docsItem = screen.getByText("docs_1").closest(".settings-item") as HTMLElement;
  fireEvent.change(within(docsItem).getByLabelText("Label (optional)"), {
    target: { value: "Docs" },
  });
  fireEvent.change(within(docsItem).getByLabelText("Absolute path"), {
    target: { value: "/data/docs" },
  });

  const booksItem = screen.getByText("books").closest(".settings-item") as HTMLElement;
  fireEvent.click(within(booksItem).getByRole("button", { name: "Remove" }));
  expect(within(booksItem).getByRole("button", { name: "Undo removal" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Saved");
  const body = fetch.mock.calls[1][1]?.body;
  if (typeof body !== "string") throw new Error("Expected JSON");
  expect(JSON.parse(body)).toEqual({
    version: "v1",
    changes: [
      {
        section: "node",
        values: {
          portable: true,
          debug: true,
          idle_reap_sec: 0,
          proxy: null,
          codex_home: "/custom/codex",
          pdfimages: "/usr/bin/pdfimages",
          plugin_env_allowlist: "ALPHA, BETA",
        },
      },
      {
        section: "harness_proxy",
        values: {
          default: null,
          claude: false,
          agy: null,
          codex: "http://127.0.0.1:8088",
          no_proxy: "localhost, corp.local",
        },
      },
      { section: "live_browser", values: { enabled: true, idle_seconds: 60 } },
      { section: "shares", name: "docs_1", values: { label: "Docs", path: "/data/docs" } },
      { section: "shares", name: "books", values: null },
    ],
  });
});

it("drops transient drafts when reverting absent harness_proxy or live_browser sections", async () => {
  const initial = { version: "v1", groups: [{ section: "node", values: { portable: false } }] };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(initial));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      hosts={[{ id: "dev", type: "local", label: "Local", connected: true }]}
      models={[]}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/Archive idle/);
  fireEvent.click(screen.getByRole("button", { name: "Node" }));

  const saveBtn = screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
  expect(saveBtn.disabled).toBe(true);

  const liveBrowser = screen.getByLabelText<HTMLInputElement>("Enable live browser streaming");
  fireEvent.click(liveBrowser);
  expect(saveBtn.disabled).toBe(false);
  fireEvent.click(liveBrowser);
  expect(saveBtn.disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Codex proxy mode"), { target: { value: "direct" } });
  expect(saveBtn.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Codex proxy mode"), { target: { value: "inherit" } });
  expect(saveBtn.disabled).toBe(true);
});

it("edits self-hosted center server and rtc settings including masked Clear", async () => {
  const initial = {
    version: "v2",
    groups: [
      { section: "workspace", values: { archive_after_days: 7 } },
      {
        section: "server",
        values: { port: 9800, host: "0.0.0.0", web_dir: null, debug: false },
      },
      {
        section: "rtc",
        values: {
          stun: "stun:old:3478",
          turn_urls: true,
          turn_key_id: "key-1",
          turn_key_api_token: true,
          turn_secret: true,
        },
      },
    ],
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(initial))
    .mockResolvedValueOnce(Response.json(initial));
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      hosts={[{ id: "nodeA", type: "remote", label: "Node A", connected: true }]}
      models={[]}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/Archive idle/);
  expect(screen.queryByRole("button", { name: "Node" })).toBeNull();

  fireEvent.change(screen.getByLabelText("Bind host"), { target: { value: "127.0.0.1" } });
  fireEvent.change(screen.getByLabelText("Port"), { target: { value: "8443" } });
  fireEvent.change(screen.getByLabelText("Web directory"), { target: { value: "./dist/web" } });
  const serverDebug = screen.getByLabelText<HTMLInputElement>("Enable debug endpoints");
  expect(serverDebug.checked).toBe(false);
  fireEvent.click(serverDebug);

  fireEvent.change(screen.getByLabelText("STUN server"), {
    target: { value: "stun:new.example.com:3478" },
  });
  const turnUrls = screen.getByLabelText<HTMLInputElement>("TURN URLs");
  expect(turnUrls.type).toBe("password");
  fireEvent.click(
    within(turnUrls.closest(".settings-field")!).getByRole("button", { name: "Clear" }),
  );
  const turnApiToken = screen.getByLabelText<HTMLInputElement>("TURN key API token");
  fireEvent.change(turnApiToken, { target: { value: "new-api-token" } });
  expect(trimmedHtml()).not.toContain("new-api-token");
  const turnSecret = screen.getByLabelText<HTMLInputElement>("TURN secret");
  fireEvent.click(
    within(turnSecret.closest(".settings-field")!).getByRole("button", { name: "Clear" }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Saved");
  const body = fetch.mock.calls[1][1]?.body;
  if (typeof body !== "string") throw new Error("Expected JSON");
  expect(JSON.parse(body)).toEqual({
    version: "v2",
    changes: [
      {
        section: "server",
        values: { host: "127.0.0.1", port: 8443, web_dir: "./dist/web", debug: true },
      },
      {
        section: "rtc",
        values: {
          stun: "stun:new.example.com:3478",
          turn_urls: null,
          turn_key_api_token: "new-api-token",
          turn_secret: null,
        },
      },
    ],
  });
});

it("switches between online remote nodes and hides Center option in Cloudflare mode", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((url) => {
    const target = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    return Promise.resolve(
      Response.json({
        version: target.includes("nodeB") ? "b1" : "a1",
        groups: [
          {
            section: "node",
            values: { codex_home: target.includes("nodeB") ? "/b/.codex" : "/a/.codex" },
          },
        ],
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <SettingsDialog
      centerSettings={false}
      hosts={[
        { id: "offline", type: "remote", label: "Offline", connected: false },
        { id: "nodeA", type: "remote", label: "Node A", connected: true },
        { id: "nodeB", type: "remote", label: "Node B", connected: true },
      ]}
      models={[]}
      onClose={vi.fn()}
    />,
  );
  const configSelect = screen.getByLabelText<HTMLSelectElement>("Configuration");
  expect(configSelect.value).toBe("nodeA");
  expect(screen.queryByRole("option", { name: "Center" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Login" })).toBeNull();
  await screen.findByRole("button", { name: "Node" });
  fireEvent.click(screen.getByRole("button", { name: "Node" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Codex home directory")).value).toBe(
    "/a/.codex",
  );
  expect(fetch.mock.calls[0][0]).toBe("api/settings?host=nodeA");

  fireEvent.change(configSelect, { target: { value: "nodeB" } });
  fireEvent.click(await screen.findByRole("button", { name: "Node" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Codex home directory")).value).toBe(
    "/b/.codex",
  );
  expect(fetch.mock.calls[1][0]).toBe("api/settings?host=nodeB");

  fireEvent.click(screen.getByLabelText("Enable debug endpoints"));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Saved");
  expect(fetch.mock.calls[2][0]).toBe("api/settings?host=nodeB");
  expect(fetch.mock.calls[2][1]?.method).toBe("PATCH");
  const body = fetch.mock.calls[2][1]?.body;
  if (typeof body !== "string") throw new Error("Expected JSON");
  expect(JSON.parse(body)).toEqual({
    version: "b1",
    changes: [{ section: "node", values: { debug: true } }],
  });
});
