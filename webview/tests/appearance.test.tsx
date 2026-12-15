/// <reference types="node" />
import "./loadThemes";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  appearanceReady,
  getAppearance,
  startAppearance,
  themes,
  updateAppearance,
  type ThemeViews,
} from "../src/appearance";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
import lagoon from "../src/themes/lagoon/styles.css?raw";
import ember from "../src/themes/ember/styles.css?raw";
import css from "../src/styles.css?raw";
import html from "../index.html?raw";

const key = "agent-team.appearance";
const root = document.documentElement;
const style = document.createElement("style");
const meta = document.createElement("meta");
let stop: () => void;
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    clear: () => values.clear(),
  });
  style.textContent = css + lagoon + ember;
  meta.name = "theme-color";
  document.head.append(style, meta);
  stop = startAppearance();
});
afterEach(() => {
  cleanup();
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  style.remove();
  meta.remove();
  delete root.dataset.theme;
  root.removeAttribute("style");
});

const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = () => fireEvent.click(screen.getByText("Appearance"));
const variable = (name: string) => root.style.getPropertyValue(name);

it("loads views only on demand, ignores superseded loads and releases plugin styling", async () => {
  let resolve!: (views: ThemeViews) => void;
  const pending = new Promise<ThemeViews>((done) => {
    resolve = done;
  });
  const load = vi.fn(() => pending);
  const release = vi.fn();
  themes.push({
    id: "lazy",
    name: "Lazy",
    defaults: { font: { name: "Custom", family: "Custom" }, size: 17 },
    load,
    apply: () => release,
  });
  try {
    expect(load).not.toHaveBeenCalled();
    updateAppearance({ theme: "lazy" });
    updateAppearance({ size: 16 });
    expect(load).toHaveBeenCalledOnce();
    updateAppearance({ theme: "lagoon" });
    resolve({ Options: () => null });
    await appearanceReady();
    expect(root.dataset.theme).toBe("lagoon");
    updateAppearance({ theme: "lazy" });
    expect(variable("--font-size")).toBe("16px");
    expect(variable("--font-ui")).toBe("Custom");
    expect(getAppearance().theme.Options).toBeDefined();
    updateAppearance({ theme: "one-dark" });
    expect(release).toHaveBeenCalledOnce();
  } finally {
    themes.pop();
  }
});
it("retains typography and the saved choice if a plugin chunk fails", async () => {
  themes.push({
    id: "failed",
    name: "Failed",
    defaults: { font: "mono", size: 12 },
    load: () => Promise.reject(new Error("offline")),
  });
  try {
    updateAppearance({ theme: "failed", font: "system", size: 17 });
    await appearanceReady();
    expect(root.dataset.theme).toBe("one-dark");
    expect(variable("--font-size")).toBe("17px");
    expect(getAppearance().prefs.theme).toBe("failed");
  } finally {
    themes.pop();
  }
});

it("filters both ways and restores the saved mobile theme after a desktop fallback", () => {
  stop();
  const media = Object.assign(new EventTarget(), { matches: false });
  const resize = (mobile: boolean) =>
    act(() => {
      media.matches = mobile;
      media.dispatchEvent(new Event("change"));
    });
  vi.stubGlobal("matchMedia", (query: string) => {
    expect(query).toBe("(max-width: 768px), (max-height: 500px)");
    return media;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  themes.push({ ...themes[0], id: "wide", name: "Wide", devices: ["desktop"] });
  try {
    stop = startAppearance();
    render(<SettingsDialog models={[]} onClose={() => {}} />);
    open();
    const select = screen.getByLabelText<HTMLSelectElement>("Theme");
    const options = () => Array.from(select.options, (option) => option.value);
    expect(options()).toEqual(["one-dark", "lagoon", "bloom", "wide"]);
    change("Theme", "bloom");
    expect(root.dataset.theme).toBe("bloom");
    resize(true);
    expect(select.value).toBe("bloom");
    resize(false);
    expect(select.value).toBe("bloom");
    change("Theme", "wide");
    resize(true);
    expect(options()).toEqual(["one-dark", "lagoon", "ember", "bloom"]);
    expect(select.value).toBe("one-dark");
    change("Theme", "ember");
    expect(root.dataset.theme).toBe("ember");
    expect(variable("--font-size")).toBe("15px");
    change("Font size", "17");
    resize(false);
    expect(select.value).toBe("one-dark");
    expect(root.dataset.theme).toBe("one-dark");
    expect(variable("--font-size")).toBe("17px");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ theme: "ember", size: 17 });
    localStorage.setItem(key, JSON.stringify({ theme: "ember" }));
    fireEvent(window, new StorageEvent("storage", { key }));
    expect(root.dataset.theme).toBe("one-dark");
    expect(variable("--font-size")).toBe("13px");
    resize(true);
    expect(select.value).toBe("ember");
    expect(variable("--font-size")).toBe("15px");
  } finally {
    themes.pop();
  }
});

it("keeps explicit defaults across themes and reloads, then resets each field independently", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  render(<SettingsDialog models={[]} onClose={() => {}} />);
  await screen.findByRole("alert");
  open();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Save changes")).toBeNull();
  expect(root.dataset.theme).toBe("one-dark");
  expect(meta.content).toBe("#21252b");
  change("Font", "sarasa");
  change("Font size", "16");
  change("Theme", "lagoon");
  expect(meta.content).toBe("#0b202a");
  expect(variable("--font-ui")).toBe("var(--font-mono)");
  expect(variable("--font-size")).toBe("16px");
  cleanup();
  stop();
  root.removeAttribute("style");
  stop = startAppearance();
  expect(getAppearance().prefs).toEqual({ theme: "lagoon", font: "sarasa", size: 16 });
  expect(variable("--font-size")).toBe("16px");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  render(<SettingsDialog models={[]} onClose={() => {}} />);
  open();
  const reset = screen.getByRole("button", { name: "Reset font to theme default" });
  expect(reset.querySelector("svg")).toBeTruthy();
  fireEvent.click(reset);
  expect(document.activeElement).toBe(screen.getByLabelText("Font"));
  expect(variable("--font-ui")).toBe("system-ui, sans-serif");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ theme: "lagoon", size: 16 });
  change("Theme", "one-dark");
  expect(variable("--font-ui")).toBe("var(--font-mono)");
  expect(variable("--font-size")).toBe("16px");
  fireEvent.click(screen.getByRole("button", { name: "Reset font size to theme default" }));
  expect(variable("--font-size")).toBe("13px");
  change("Theme", "lagoon");
  expect(variable("--font-size")).toBe("14px");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ theme: "lagoon" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("syncs external changes and clear while open without losing pending server edits", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ version: "v", groups: [] }));
  vi.stubGlobal("fetch", fetch);
  render(<SettingsDialog models={[]} onClose={() => {}} />);
  await screen.findByLabelText(/Archive idle/);
  change("Archive idle workspaces after (days, 0 disables)", "42");
  open();
  change("Font", "mono");
  expect(variable("--font-ui")).toBe("ui-monospace, monospace");
  localStorage.setItem(key, JSON.stringify({ theme: "lagoon", size: 15 }));
  fireEvent(window, new StorageEvent("storage", { key }));
  expect(screen.getByLabelText<HTMLSelectElement>("Theme").value).toBe("lagoon");
  expect(variable("--font-size")).toBe("15px");
  localStorage.clear();
  fireEvent(window, new StorageEvent("storage"));
  expect(root.dataset.theme).toBe("one-dark");
  expect(variable("--font-size")).toBe("13px");
  fireEvent.click(screen.getByText("General"));
  expect(screen.getByLabelText<HTMLInputElement>(/Archive idle/).value).toBe("42");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("selects the stored palette before app startup and rejects corrupt preferences", () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  localStorage.setItem(key, JSON.stringify({ theme: "lagoon" }));
  runInNewContext(script, { document, localStorage });
  expect(root.dataset.theme).toBe("lagoon");
  localStorage.setItem(key, "{");
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(getAppearance().prefs).toEqual({ theme: "one-dark" });
  localStorage.setItem(key, JSON.stringify({ theme: "missing", font: "constructor", size: 17 }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(getAppearance().prefs).toEqual({ theme: "one-dark", size: 17 });
  localStorage.setItem(key, JSON.stringify({ theme: "lagoon", size: 1000 }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(variable("--font-size")).toBe("14px");
});

it("preserves loaded preferences when storage access is revoked, but honors a real clear", () => {
  localStorage.setItem(key, JSON.stringify({ theme: "lagoon", font: "mono" }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  const deny = () => {
    throw new Error("blocked");
  };
  vi.spyOn(localStorage, "getItem").mockImplementation(deny);
  vi.spyOn(localStorage, "setItem").mockImplementation(deny);
  updateAppearance({ size: 18 });
  expect(getAppearance().prefs).toEqual({ theme: "lagoon", font: "mono", size: 18 });
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(getAppearance().saved).toBe(false);
  expect(variable("--font-size")).toBe("18px");
  vi.restoreAllMocks();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage"));
  expect(getAppearance().prefs).toEqual({ theme: "one-dark" });
});

it("keeps changes in memory if browser storage is blocked", () => {
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  updateAppearance({ theme: "lagoon" });
  updateAppearance({ size: 16 });
  expect(getAppearance().saved).toBe(false);
  expect(root.dataset.theme).toBe("lagoon");
  expect(variable("--font-size")).toBe("16px");
});

it("keeps the center draft while switching themes with every device offline", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ version: "1", groups: [] })));
  render(
    <SettingsDialog
      hosts={[{ type: "remote", id: "r", label: "Remote", connected: false }]}
      models={[]}
      onClose={() => {}}
    />,
  );
  const days = await screen.findByLabelText(/Archive idle/);
  fireEvent.change(days, { target: { value: "13" } });
  open();
  change("Theme", "lagoon");
  expect(root.dataset.theme).toBe("lagoon");
  fireEvent.click(screen.getByText("General"));
  expect(screen.getByLabelText<HTMLInputElement>(/Archive idle/).value).toBe("13");
});
