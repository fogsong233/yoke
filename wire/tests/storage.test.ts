import { expect, it } from "vitest";
import { storagePlan } from "../src/kernel/storage";

it("selects the config file in CLI, environment, bootstrap and default order", () => {
  const candidates = {
    config: "D:\\Yoke 桌面\\studio.toml",
    explicit: "/cli/config.toml",
    yokeConfig: "/env/custom.toml",
    yoke: "/env/data/config.toml",
    legacy: "/legacy/config.toml",
    bootstrap: { config_path: "/安装目录/自定义.toml" },
    fallback: "/default/config.toml",
  };
  const { config, ...byDirectory } = candidates;
  const { explicit, ...byEnvironment } = byDirectory;
  const { yokeConfig, ...byData } = byEnvironment;
  const { yoke, ...byLegacy } = byData;
  const { legacy, ...byBootstrap } = byLegacy;
  const { bootstrap, fallback } = byBootstrap;
  expect(storagePlan(candidates)).toBe(config);
  expect(storagePlan(byDirectory)).toBe(explicit);
  expect(storagePlan(byEnvironment)).toBe(yokeConfig);
  expect(storagePlan(byData)).toBe(yoke);
  expect(storagePlan(byLegacy)).toBe(legacy);
  expect(storagePlan(byBootstrap)).toBe(bootstrap.config_path);
  expect(storagePlan({ fallback })).toBe(fallback);
});
