import { z } from "zod";
import type { ColorMode } from "./colorMode";
import { readSetting } from "../core/settings";

export const appearanceKey = "yoke.studio.appearance";
export const defaultSizes = { ui: 12, chat: 13, list: 12, code: 12, hint: 11 };
type FontRole = keyof typeof defaultSizes;
export const sizeLimits = { ui: 18, chat: 24, list: 20, code: 24, hint: 18 };
const size = (role: FontRole) =>
  z.number().int().min(10).max(sizeLimits[role]).catch(defaultSizes[role]);
const sizes = z.object({
  ui: size("ui"),
  chat: size("chat"),
  list: size("list"),
  code: size("code"),
  hint: size("hint"),
});
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const palette = z.object({ seed: color, panel: color, surface: color, accent: color });
export type Palette = z.infer<typeof palette>;
export const defaults: Record<ColorMode, Palette> = {
  dark: { seed: "#79c0ff", panel: "#010409", surface: "#0d1117", accent: "#79c0ff" },
  light: { seed: "#2b5787", panel: "#f9fafb", surface: "#ffffff", accent: "#2b5787" },
};
const ink = {
  dark: { text: "#f0f6fc", muted: "#9198a1", line: "#2b3139" },
  light: { text: "#20242a", muted: "#626d7b", line: "#cfd4dc" },
};
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function mix(a: string, b: string, amount: number) {
  const target = rgb(b);
  return (
    "#" +
    rgb(a)
      .map((v, i) =>
        Math.round(v + (target[i] - v) * amount)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
function luminance(hex: string) {
  const [r, g, b] = rgb(hex)
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function minimum(p: Palette, foreground: string) {
  return Math.min(ratio(p.panel, foreground), ratio(p.surface, foreground));
}
export function legible(mode: ColorMode, p: Palette) {
  return [ink[mode].text, ink[mode].muted, p.accent].every((fg) => minimum(p, fg) >= 4.5);
}
export function derivePalette(mode: ColorMode, seed: string): Palette {
  const original = defaults[mode];
  if (seed === original.seed) return original;
  const dark = mode === "dark";
  const p = {
    seed,
    accent: seed,
    panel: mix(dark ? "#010205" : "#ffffff", seed, dark ? 0.045 : 0.04),
    surface: mix(dark ? "#0b0e12" : "#ffffff", seed, dark ? 0.075 : 0.01),
  };
  for (let i = 1; i <= 100 && minimum(p, p.accent) < 4.5; i++)
    p.accent = mix(seed, ink[mode].text, i / 100);
  return p;
}
const theme = (mode: ColorMode) =>
  palette
    .refine((p) => legible(mode, p))
    .optional()
    .catch(undefined);
const preferences = z.object({
  fonts: sizes.catch(defaultSizes),
  dark: theme("dark"),
  light: theme("light"),
});
export type DisplaySettings = z.infer<typeof preferences>;
export function readDisplay(): DisplaySettings {
  try {
    return preferences.parse(JSON.parse(readSetting(appearanceKey) ?? "{}"));
  } catch {
    return { fonts: defaultSizes };
  }
}
export const lineHeight = (code: number) => Math.round(code * 1.5);

export function applyDisplay(root: HTMLElement, mode: ColorMode, display: DisplaySettings) {
  const { ui, chat, list, code, hint } = display.fonts;
  const vars: Record<string, number> = {
    ui,
    chat,
    list,
    code,
    meta: hint,
    micro: hint,
    body: ui + 1,
    heading: ui + 4,
  };
  for (const [key, value] of Object.entries(vars))
    root.style.setProperty("--fs-" + key, value + "px");
  root.style.setProperty("--code-line-height", lineHeight(code) + "px");
  const p = display[mode];
  const colors = {
    "bg-sidebar": p?.panel,
    "bg-popover": p?.panel,
    "bg-rail": p?.surface,
    "bg-canvas": p?.surface,
    "bg-surface": p?.surface,
    "bg-active": p && mix(p.panel, p.accent, 0.12),
    "bg-surface-2": p && mix(p.surface, p.accent, 0.08),
    "border-hairline": p && mix(ink[mode].line, p.surface, 0.15),
    "border-focus": p?.accent,
    info: p?.accent,
    accent: p?.accent,
  };
  for (const [key, value] of Object.entries(colors)) {
    if (value) root.style.setProperty("--" + key, value);
    else root.style.removeProperty("--" + key);
  }
}
