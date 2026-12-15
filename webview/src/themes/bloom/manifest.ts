import type { Theme } from "../../appearance";
import "./palettes.css";
export const tones = ["Iris", "Jade", "Rose", "Amber"];
export default {
  id: "bloom",
  name: "Bloom",
  order: 30,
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
