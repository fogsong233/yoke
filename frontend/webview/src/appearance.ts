import type { ComponentType } from "react";
import type { useServer } from "./state/useServer";
import { tones } from "./themes/bloom/manifest";
import { PHONE } from "./viewport/viewport";

export const fonts = {
  sarasa: { name: "Sarasa Mono SC", family: "var(--font-mono)" },
  system: { name: "System UI", family: "system-ui, sans-serif" },
  mono: { name: "System monospace", family: "ui-monospace, monospace" },
};
export const sizes = [12, 13, 14, 15, 16, 17, 18];

type Typography = { font: keyof typeof fonts; size: number };
export type Device = "mobile" | "desktop";
export type Preferences = { theme: string; tone?: number; night?: boolean } & Partial<Typography>;
export type ThemeProps = {
  children?: import("react").ReactNode;
  nav: import("./core/navigation").Navigation;
  drafts: import("./core/controllers/useDrafts").Drafts;
  controllers: import("./core/controllers/useWorkspaceControllers").WorkspaceControllers;
  server: ReturnType<typeof useServer>;
  openSettings: () => void;
};
export type ThemeViews = {
  Root?: ComponentType<ThemeProps>;
  Options?: ComponentType;
  stylesheet?: string | readonly string[];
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
  standalone?: boolean;
  defaultFor?: Device;
  themeColor?: string;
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
let legacyStyles: string[] | undefined;
let loadingLegacy: Promise<void> | undefined;

function loadLegacyStyles(): Promise<void> {
  if (legacyStyles !== undefined) return Promise.resolve();
  return (loadingLegacy ??= import("./legacy-styles")
    .then(({ default: css }) => {
      legacyStyles = css;
    })
    .finally(() => {
      loadingLegacy = undefined;
    }));
}

function loadViews(theme: Theme): Promise<void> {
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

export async function loadTheme(theme: Theme): Promise<void> {
  if (theme.standalone) await loadViews(theme);
  else await Promise.all([loadLegacyStyles(), loadViews(theme)]);
}

export function availableThemes(device: Device) {
  return themes.filter(
    (t) => (!t.devices || t.devices.includes(device)) && (!t.standalone || t.Root || t.load),
  );
}
const key = "agent-team.appearance";
const listeners = new Set<() => void>();
const measurements = new Set<() => () => void>();

function read(): Partial<Preferences> | undefined {
  let value: string | null;
  try {
    value = localStorage.getItem(key);
  } catch {
    return undefined;
  }
  try {
    const raw = JSON.parse(value ?? "{}") as Partial<Preferences> | null;
    if (!raw) return {};
    const prefs: Partial<Preferences> = {};
    if (themes.some((t) => t.id === raw.theme)) prefs.theme = raw.theme;
    if (typeof raw.font === "string" && Object.hasOwn(fonts, raw.font)) prefs.font = raw.font;
    if (typeof raw.size === "number" && sizes.includes(raw.size)) prefs.size = raw.size;
    if (
      typeof raw.tone === "number" &&
      Number.isInteger(raw.tone) &&
      raw.tone >= 0 &&
      raw.tone < tones.length
    )
      prefs.tone = raw.tone;
    if (typeof raw.night === "boolean") prefs.night = raw.night;
    return prefs;
  } catch {
    return {};
  }
}

function resolve(preferences: Partial<Preferences>, device: Device, saved = true) {
  const available = availableThemes(device);
  const theme =
    available.find((t) => t.id === preferences.theme) ??
    available.find((t) => t.defaultFor === device) ??
    available[0];
  return { prefs: { ...preferences, theme: preferences.theme ?? theme.id }, theme, saved, device };
}
let preferences: Partial<Preferences> = {};
let current = resolve(preferences, "desktop");

let dispose: (() => void) | undefined;
let stylesheets: HTMLStyleElement[] = [];
let styledTheme: Theme | undefined;
let desired = current;
let ready = Promise.resolve();
let settle: (() => void) | undefined;
export const appearanceReady = () => ready;

function settleAppearance() {
  settle?.();
  settle = undefined;
}

function removeStyles() {
  for (const style of stylesheets) style.remove();
  stylesheets = [];
  styledTheme = undefined;
}

function mountStyles(theme: Theme) {
  if (styledTheme === theme) return;
  removeStyles();
  styledTheme = theme;
  const themeStyles = typeof theme.stylesheet === "string" ? [theme.stylesheet] : theme.stylesheet;
  const sheets = [...(theme.standalone ? [] : (legacyStyles ?? [])), ...(themeStyles ?? [])];
  stylesheets = sheets.map((css) => {
    const style = document.createElement("style");
    style.dataset.themeStyles = theme.id;
    style.textContent = css;
    return style;
  });
  document.head.append(...stylesheets);
}

function apply(next: typeof current) {
  desired = next;
  if (next.theme.load || (!next.theme.standalone && legacyStyles === undefined)) {
    // Startup waits for the current choice even if a different load won the race.
    if (!settle) ready = new Promise<void>((resolve) => (settle = resolve));
    void loadTheme(next.theme).then(
      () => {
        if (desired === next)
          apply(next.theme.standalone && !next.theme.Root ? { ...next, theme: themes[0] } : next);
      },
      () => {
        if (desired !== next) return;
        if (next.theme !== themes[0]) apply({ ...next, theme: themes[0] });
        else settleAppearance();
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
  root.dataset.layout = theme.standalone ? "standalone" : (theme.layout ?? "classic");
  delete root.dataset.tone;
  delete root.dataset.night;
  dispose = theme.apply?.(root, prefs);
  mountStyles(theme);
  const font = prefs.font ?? theme.defaults.font;
  root.style.setProperty("--font-ui", (typeof font === "string" ? fonts[font] : font).family);
  root.style.setProperty("--font-size", `${prefs.size ?? theme.defaults.size}px`);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta)
    meta.content =
      theme.themeColor ?? getComputedStyle(root).getPropertyValue("--bg-secondary").trim();
  restore.forEach((finish) => finish());
  settleAppearance();
  listeners.forEach((notify) => notify());
}

export function startAppearance() {
  const media = window.matchMedia?.(PHONE);
  const device = () => (media?.matches ? "mobile" : "desktop");
  function resize() {
    apply(resolve(preferences, device(), desired.saved));
  }
  function sync(event?: StorageEvent) {
    if (event && event.key !== key && event.key !== null) return;
    const prefs = read();
    if (prefs) {
      preferences = prefs;
      apply(resolve(preferences, device()));
    } else resize();
  }
  window.addEventListener("storage", sync);
  media?.addEventListener("change", resize);
  sync();
  return () => {
    window.removeEventListener("storage", sync);
    media?.removeEventListener("change", resize);
    desired = current;
    settleAppearance();
    dispose?.();
    dispose = undefined;
    removeStyles();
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
  const prefs = { ...(desired.saved ? (read() ?? preferences) : preferences), ...change };
  if (prefs.theme === undefined) delete prefs.theme;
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
  preferences = prefs;
  apply(resolve(preferences, desired.device, saved));
}
