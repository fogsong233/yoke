import type { Theme } from "../../appearance";
export const tones = [
  { name: "Iris", swatch: "#5351dc" },
  { name: "Jade", swatch: "#007865" },
  { name: "Rose", swatch: "#ae3a78" },
  { name: "Amber", swatch: "#aa5411" },
  { name: "Monochrome", swatch: "#151515" },
];
export default {
  id: "bloom",
  name: "Bloom",
  order: 30,
  defaultFor: "mobile",
  defaults: {
    font: { name: "Google Sans Flex", family: '"Google Sans Flex", system-ui, sans-serif' },
    size: 15,
  },
  layout: "expressive",
  apply(root, prefs) {
    root.dataset.tone = String(prefs.tone ?? 0);
    root.dataset.night = prefs.night ? "1" : "0";
    root.style.setProperty("--reading-size", `${prefs.size ?? 13}px`);
    return () => {
      delete root.dataset.tone;
      delete root.dataset.night;
      root.style.removeProperty("--reading-size");
    };
  },
  load: async () => (await import("./views")).default,
} satisfies Theme;
