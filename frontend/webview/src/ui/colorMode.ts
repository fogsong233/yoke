import { useSyncExternalStore } from "react";
import { appearanceKey, readDisplay, applyDisplay, type DisplaySettings } from "./appearance";
import { readSetting, writeSetting } from "../core/settings";

export type ColorMode = "dark" | "light";

const key = "agent-team.appearance";
const listeners = new Set<() => void>();

function readMode(migrate = false): ColorMode {
  try {
    const stored = JSON.parse(readSetting(key) ?? "null") as {
      theme?: string;
      night?: boolean;
    } | null;
    if (stored && typeof stored === "object") {
      const next =
        stored.theme === "light" || (stored.theme === "bloom" && stored.night !== true)
          ? "light"
          : "dark";
      if (migrate && stored.theme !== next) writeSetting(key, JSON.stringify({ theme: next }));
      return next;
    }
  } catch {
    // A damaged preference is equivalent to a fresh install.
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

let mode = readMode();
let display = readDisplay();

function apply(next: ColorMode) {
  const root = document.documentElement;
  root.dataset.theme = next;
  applyDisplay(root, next, display);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg-rail").trim();
  mode = next;
  listeners.forEach((listener) => listener());
}

export function startColorMode() {
  const refresh = () => apply(readMode());
  display = readDisplay();
  const media = window.matchMedia?.("(prefers-color-scheme: light)");
  const sync = (event: StorageEvent) => {
    if (event.key === appearanceKey || event.key === null) display = readDisplay();
    if (event.key === key || event.key === appearanceKey || event.key === null) refresh();
  };
  apply(readMode(true));
  window.addEventListener("storage", sync);
  media?.addEventListener("change", refresh);
  return () => {
    window.removeEventListener("storage", sync);
    media?.removeEventListener("change", refresh);
  };
}

export function setColorMode(next: ColorMode) {
  writeSetting(key, JSON.stringify({ theme: next }));
  apply(next);
}

export function subscribeColorMode(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useColorMode() {
  return useSyncExternalStore(subscribeColorMode, () => mode);
}

export function useDisplay() {
  return useSyncExternalStore(subscribeColorMode, () => display);
}
export function setDisplay(next: DisplaySettings) {
  display = next;
  writeSetting(appearanceKey, JSON.stringify(next));
  apply(mode);
}
