import type { Theme } from "../../appearance";
import stylesheet from "./styles.css?inline";
export default {
  id: "lagoon",
  order: 10,
  name: "Lagoon",
  stylesheet,
  defaults: { font: "system", size: 14 },
} satisfies Theme;
