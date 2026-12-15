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
export type Preferences = { theme: string; tone?: number; night?: boolean } & Partial<Typography>;
export type ThemeProps = {
  children?: import("react").ReactNode;
  nav: import("./core/navigation").Navigation;
  drafts: ReturnType<typeof import("./App").useDrafts>;
  server: ReturnType<typeof useServer>;
  openSettings: () => void;
};
export type ThemeViews = {
  Root?: ComponentType<ThemeProps>;
  Options?: ComponentType;
  widgets?: import("./ui/widgets").Widgets;
  Sidebar?: ComponentType<import("./sidebar/Sidebar").SidebarProps>;
  Message?: ComponentType<
    import("react").ComponentProps<typeof import("./chat/messages").MessageItem>
  >;
};
export type Theme = ThemeViews & {
  id: string;
  name: string;
  order?: number;
  defaults: { font: Typography["font"] | { name: string; family: string }; size: number };
  devices?: readonly Device[];
  layout?: "expressive";
  apply?: (root: HTMLElement, prefs: Readonly<Preferences>) => () => void;
  load?: () => Promise<ThemeViews>;
};

const manifests = import.meta.glob<Theme>("./themes/*/manifest.ts", {
  eager: true,
  import: "default",
});
const priority = (theme: Theme) => (theme.id === "one-dark" ? -Infinity : (theme.order ?? 100));
export const themes = Object.values(manifests).sort((a, b) => priority(a) - priority(b));
export function expressiveLayout(root = document.documentElement) {
  return themes.find((theme) => theme.id === root.dataset.theme)?.layout === "expressive";
}
const loading = new WeakMap<Theme, Promise<void>>();
export function loadTheme(theme: Theme): Promise<void> {
  if (!theme.load) return Promise.resolve();
  const pending = loading.get(theme);
  if (pending) return pending;
  const task = theme
    .load()
    .then((views) => {
      Object.assign(theme, views);
      delete theme.load;
    })
    .finally(() => loading.delete(theme));
  loading.set(theme, task);
  return task;
}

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
    if (
      typeof raw.tone === "number" &&
      Number.isInteger(raw.tone) &&
      raw.tone >= 0 &&
      raw.tone <= 3
    )
      prefs.tone = raw.tone;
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

let dispose: (() => void) | undefined;
let desired = current;
let ready = Promise.resolve();
export const appearanceReady = () => ready;

function apply(next: typeof current) {
  desired = next;
  if (next.theme.load) {
    ready = loadTheme(next.theme).then(
      () => {
        if (desired === next) apply(next);
      },
      () => {
        if (desired === next) apply({ ...next, theme: themes[0] });
      },
    );
    return;
  }
  const restore = Array.from(measurements, (measure) => measure());
  dispose?.();
  current = next;
  const { theme, prefs } = current;
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.dataset.layout = theme.layout ?? "classic";
  delete root.dataset.tone;
  delete root.dataset.night;
  dispose = theme.apply?.(root, prefs);
  const font = prefs.font ?? theme.defaults.font;
  root.style.setProperty("--font-ui", (typeof font === "string" ? fonts[font] : font).family);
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
    apply(resolve(desired.prefs, device(), desired.saved));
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
  const prefs = { ...(desired.saved ? (read() ?? desired.prefs) : desired.prefs), ...change };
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
  apply(resolve(prefs, desired.device, saved));
}
