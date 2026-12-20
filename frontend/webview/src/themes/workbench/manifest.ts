import type { Theme } from "../../appearance";
import { BRAND_NAME } from "../../core/brand";

export default {
  id: "workbench",
  name: `${BRAND_NAME} Workbench`,
  order: 10,
  devices: ["desktop"],
  standalone: true,
  defaultFor: "desktop",
  themeColor: "#010409",
  defaults: {
    font: {
      name: "Google Sans Flex",
      family:
        '"Google Sans Flex", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    },
    size: 14,
  },
  async load() {
    const [{ Shell }, tokens, shell, stream, inspector, board] = await Promise.all([
      import("./Shell"),
      import("./tokens.css?inline"),
      import("./workbench.css?inline"),
      import("./stream.css?inline"),
      import("./inspector.css?inline"),
      import("./board.css?inline"),
    ]);
    return {
      Root: Shell,
      stylesheet: [tokens.default, shell.default, stream.default, inspector.default, board.default],
    };
  },
} satisfies Theme;
