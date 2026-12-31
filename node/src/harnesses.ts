import type { HarnessRuntime } from "avionics";
import type { ModelOption } from "yoke-wire/presets";
import { maxNodeModels } from "yoke-wire/protocol/harness";
import { limitModelGroups } from "./models";

export function harnessModels(runtime: HarnessRuntime, models: ModelOption[]): ModelOption[] {
  const routes = runtime.customModels();
  const drivers = new Set(routes.map((model) => model.driver));
  const available = new Set([...drivers].filter((driver) => runtime.status(driver).available));
  const custom = routes.flatMap((model): ModelOption[] =>
    available.has(model.driver)
      ? [
          {
            id: model.id,
            label: model.label,
            backend: "acp",
            harness: model.driver,
            effortLevels: [],
          },
        ]
      : [],
  );
  const groups = new Map<ModelOption["backend"], ModelOption[]>();
  const excluded = new Set(
    models.map((model) => model.backend).filter((backend) => !runtime.enabled(backend)),
  );
  for (const model of models) {
    if (excluded.has(model.backend)) continue;
    const group = groups.get(model.backend);
    if (group) group.push(model);
    else groups.set(model.backend, [model]);
  }
  return [...limitModelGroups([...groups.values()], maxNodeModels - custom.length), ...custom];
}
