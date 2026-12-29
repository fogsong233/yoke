import { kernel } from "./runtime";

// Candidates already name config files. Path syntax and filesystem access
// belong to the host, including resolving storage and install in the chosen file.
export function storagePlan(input: {
  config?: string;
  explicit?: string;
  yokeConfig?: string;
  yoke?: string;
  legacy?: string;
  bootstrap?: { config_path: string };
  fallback: string;
}): string {
  const { config, explicit, yokeConfig, yoke, legacy, bootstrap, fallback } = input;
  const selected = kernel().configSource(
    Number(config !== undefined),
    Number(explicit !== undefined),
    Number(yokeConfig !== undefined),
    Number(yoke !== undefined),
    Number(legacy !== undefined),
    Number(bootstrap !== undefined),
  );
  return [config, explicit, yokeConfig, yoke, legacy, bootstrap?.config_path, fallback][selected]!;
}
