// Process-local file bindings. Only a running host registers one. Embedded
// centers with separate roots do not inherit the foreground host's secrets.
const active = new Map<string, string>();

export function bindStorage({ dataDir, configPath }: { dataDir: string; configPath: string }) {
  if (active.has(dataDir)) throw Error("Data directory already active");
  active.set(dataDir, configPath);
  return () => active.delete(dataDir);
}

export function configurationFile(dataDir: string, join: (...parts: string[]) => string) {
  return active.get(dataDir) ?? join(dataDir, "config.toml");
}
