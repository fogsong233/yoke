import { readFileSync, writeFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
const packages = lock.packages;
const providers = ["@anthropic-ai/claude-agent-sdk", "@openai/codex", "@cursor/sdk"];
const names = new Set();
function dependencies(entry) {
  return Object.keys({ ...entry.dependencies, ...entry.peerDependencies }).filter(
    (name) => !entry.peerDependenciesMeta?.[name]?.optional,
  );
}
function add(name) {
  if (names.has(name)) return;
  const entry = packages[`node_modules/${name}`];
  if (!entry?.integrity?.startsWith("sha512-") || new URL(entry.resolved).protocol !== "https:")
    throw new Error(`Missing pinned release for ${name}`);
  names.add(name);
  for (const dependency of dependencies(entry)) add(dependency);
}
add("@cursor/sdk");
for (const provider of providers) {
  for (const platform of Object.keys(packages[`node_modules/${provider}`].optionalDependencies))
    add(platform);
}
const releases = Object.fromEntries(
  [...names].sort().map((name) => {
    const { version, resolved: url, integrity } = packages[`node_modules/${name}`];
    return [
      name,
      {
        version,
        url,
        sha512: Buffer.from(integrity.slice(7), "base64").toString("hex"),
        dependencies: dependencies(packages[`node_modules/${name}`]),
      },
    ];
  }),
);
const output = new URL("../src/harness/npm-releases.json", import.meta.url);
const data = JSON.stringify(releases, null, 2) + "\n";
if (process.argv.includes("--check")) {
  const actual = JSON.stringify(JSON.parse(readFileSync(output, "utf8"))) + "\n";
  if (actual !== JSON.stringify(releases) + "\n")
    throw Error("Run node avionics/scripts/sync-releases.mjs after updating harness packages");
} else writeFileSync(output, data);
