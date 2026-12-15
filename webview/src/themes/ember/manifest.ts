import type { Theme } from "../../appearance";
import "./styles.css";
export default {
  id: "ember",
  order: 20,
  name: "Ember (Mobile)",
  devices: ["mobile"],
  defaults: { font: "system", size: 15 },
} satisfies Theme;
