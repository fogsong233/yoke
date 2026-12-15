import { themes, loadTheme } from "../src/appearance";
import { beforeAll } from "vitest";
beforeAll(async () => {
  await Promise.all(themes.map(loadTheme));
});
