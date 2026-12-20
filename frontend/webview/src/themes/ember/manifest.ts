import type { Theme } from "../../appearance";
import stylesheet from "./styles.css?inline";
export default {
  id: "ember",
  order: 20,
  name: "Ember (Mobile)",
  stylesheet,
  devices: ["mobile"],
  defaults: { font: "system", size: 15 },
} satisfies Theme;
