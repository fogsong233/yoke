import { useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "../core/settings";

export type ColorMode = "dark" | "light";

const key = "agent-team.appearance";
const listeners = new Set<() => void>();

function readMode(): ColorMode {
  try {
    const old = JSON.parse(readSetting(key) ?? "null") as {
      theme?: string;
      night?: boolean;
    } | null;
    if (old?.theme === "light" || (old?.theme === "bloom" && old.night === false)) return "light";
    if (old) return "dark";
  } catch {
    // A damaged preference is equivalent to a fresh install.
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

let mode = readMode();

function apply(next: ColorMode) {
  const root = document.documentElement;
  root.dataset.theme = next;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg-rail").trim();
  if (mode === next) return;
  mode = next;
  listeners.forEach((listener) => listener());
}

export function startColorMode() {
  const refresh = () => apply(readMode());
  const media = window.matchMedia?.("(prefers-color-scheme: light)");
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) refresh();
  };
  refresh();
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
