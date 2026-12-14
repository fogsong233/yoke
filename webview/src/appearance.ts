import type { ComponentType } from "react";
import type { useServer } from "./state/useServer";
import { PHONE } from "./viewport/viewport";

export const fonts = {
  sarasa: { name: "Sarasa Mono SC", family: "var(--font-mono)" },
  system: { name: "System UI", family: "system-ui, sans-serif" },
  mono: { name: "System monospace", family: "ui-monospace, monospace" },
};
export const sizes = [12, 13, 14, 15, 16, 17, 18];

type Typography = { font: keyof typeof fonts; size: number };
type Device = "mobile" | "desktop";
export const tones = ["Iris", "Jade", "Rose", "Amber"];
type Preferences = { theme: string; tone?: number; night?: boolean } & Partial<Typography>;
export const bloomFont = {
  name: "Google Sans Flex",
  family: '"Google Sans Flex", system-ui, sans-serif',
};
export type ThemeProps = {
  server: ReturnType<typeof useServer>;
  openSettings: () => void;
};
export type Theme = {
  id: string;
  name: string;
  defaults: { font: Typography["font"] | "bloom"; size: number };
  devices?: readonly Device[];
  Root?: ComponentType<ThemeProps>;
};

// Scope CSS to :root[data-theme="<id>"]. Omit Root to retain the built-in UI.
export const themes: Theme[] = [
  { id: "one-dark", name: "One Dark", defaults: { font: "sarasa", size: 13 } },
  { id: "lagoon", name: "Lagoon", defaults: { font: "system", size: 14 } },
  {
    id: "ember",
    name: "Ember (Mobile)",
    devices: ["mobile"],
    defaults: { font: "system", size: 15 },
  },
  {
    id: "bloom",
    name: "Bloom (Mobile)",
    devices: ["mobile"],
    defaults: { font: "bloom", size: 15 },
  },
];

export function availableThemes(device: Device) {
  return themes.filter((t) => !t.devices || t.devices.includes(device));
}
const key = "agent-team.appearance";
const listeners = new Set<() => void>();
const measurements = new Set<() => () => void>();

function read(): Preferences | undefined {
  let value: string | null;
  try {
    value = localStorage.getItem(key);
  } catch {
    return undefined;
  }
  try {
    const raw = JSON.parse(value ?? "{}") as Partial<Preferences>;
    const theme = themes.find((t) => t.id === raw.theme) ?? themes[0];
    const prefs: Preferences = { theme: theme.id };
    if (typeof raw.font === "string" && Object.hasOwn(fonts, raw.font)) prefs.font = raw.font;
    if (typeof raw.size === "number" && sizes.includes(raw.size)) prefs.size = raw.size;
    if (typeof raw.tone === "number" && tones[raw.tone]) prefs.tone = raw.tone;
    if (typeof raw.night === "boolean") prefs.night = raw.night;
    return prefs;
  } catch {
    return { theme: themes[0].id };
  }
}

function resolve(prefs: Preferences, device: Device, saved = true) {
  const theme = availableThemes(device).find((t) => t.id === prefs.theme) ?? themes[0];
  return { prefs, theme, saved, device };
}
let current = resolve({ theme: themes[0].id }, "desktop");

function apply(next: typeof current) {
  const restore = Array.from(measurements, (measure) => measure());
  current = next;
  const { theme, prefs } = current;
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  if (theme.id === "bloom") {
    root.dataset.tone = String(prefs.tone ?? 0);
    root.dataset.night = prefs.night ? "1" : "0";
    root.style.setProperty("--reading-size", `${prefs.size ?? 13}px`);
  } else {
    delete root.dataset.tone;
    delete root.dataset.night;
    root.style.removeProperty("--reading-size");
  }
  const font = prefs.font ?? theme.defaults.font;
  root.style.setProperty("--font-ui", (font === "bloom" ? bloomFont : fonts[font]).family);
  root.style.setProperty("--font-size", `${prefs.size ?? theme.defaults.size}px`);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg-secondary").trim();
  restore.forEach((finish) => finish());
  listeners.forEach((notify) => notify());
}

export function startAppearance() {
  const media = window.matchMedia?.(PHONE);
  const device = () => (media?.matches ? "mobile" : "desktop");
  function resize() {
    apply(resolve(current.prefs, device(), current.saved));
  }
  function sync(event?: StorageEvent) {
    if (event && event.key !== key && event.key !== null) return;
    const prefs = read();
    if (prefs) apply(resolve(prefs, device()));
    else resize();
  }
  window.addEventListener("storage", sync);
  media?.addEventListener("change", resize);
  sync();
  return () => {
    window.removeEventListener("storage", sync);
    media?.removeEventListener("change", resize);
  };
}

export const getAppearance = () => current;
export function measureAppearanceChange(measure: () => () => void) {
  measurements.add(measure);
  return () => {
    measurements.delete(measure);
  };
}
export function subscribeAppearance(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function updateAppearance(change: Partial<Preferences>) {
  const prefs = { ...(current.saved ? (read() ?? current.prefs) : current.prefs), ...change };
  if (prefs.font === undefined) delete prefs.font;
  if (prefs.size === undefined) delete prefs.size;
  if (prefs.tone === undefined) delete prefs.tone;
  if (prefs.night === undefined) delete prefs.night;
  let saved = true;
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    saved = false;
  }
  apply(resolve(prefs, current.device, saved));
}
