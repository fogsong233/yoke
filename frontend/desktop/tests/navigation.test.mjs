// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

it("keeps unconfigured drafts private and only inspects connections after pairing", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(
    readFileSync("ui/index.html", "utf8"),
    "text/html",
  ).body.innerHTML;
  const state = {
    version: "2.0.1",
    bound: true,
    configured: false,
    phase: "setup",
    folder: "D:\\Yoke",
    config_path: "D:\\Yoke\\config.toml",
    running: false,
  };
  const invoke = vi.fn(async (command) => {
    if (command === "status") return { ...state };
    if (command === "set_language") return;
    throw Error(command);
  });
  const byId = (id) => document.getElementById(id);
  const active = () => document.querySelector("nav [aria-current=page]").id;
  vi.useFakeTimers();
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    await import("../ui/setup.mjs");
    expect(active()).toBe("connection");
    expect(byId("overview").disabled).toBe(true);
    const token = byId("setup").elements.token;
    token.value = "draft";
    byId("change").click();
    expect(active()).toBe("change");
    expect(byId("paths").hidden).toBe(false);
    expect(byId("directory").value).toBe(state.folder);
    byId("cancel").click();
    expect(active()).toBe("connection");
    expect(token.value).toBe("draft");
    Object.assign(state, {
      phase: "online",
      running: true,
      configured: true,
      origin: "https://example.org",
      id: "host",
    });
    await vi.advanceTimersByTimeAsync(800);
    expect(active()).toBe("overview");
    expect(token.value).toBe("");
    byId("connection").click();
    expect(byId("details").hidden).toBe(false);
    expect(byId("setup").hidden).toBe(true);
    expect(byId("address").textContent).toBe(state.origin);
    expect(byId("config-path").textContent).toBe(state.config_path);
    byId("change").click();
    byId("cancel").click();
    expect(active()).toBe("connection");
    byId("overview").click();
    expect(byId("status").hidden).toBe(false);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "set_language",
      "status",
      "status",
    ]);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
