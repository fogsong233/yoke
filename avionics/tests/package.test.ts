import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("resolves the public runtime entry points and ships the matching declarations", () => {
  const root = resolve(__dirname, "..");
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    exports: Record<string, { types: string; default: string }>;
  };
  const fromAvionics = createRequire(resolve(root, "package.json"));
  expect(Object.keys(manifest.exports)).toEqual([".", "./compat", "./models"]);
  for (const [entry, target] of Object.entries(manifest.exports)) {
    expect(fromAvionics.resolve("avionics" + entry.slice(1))).toBe(resolve(root, target.default));
    expect(existsSync(resolve(root, target.types))).toBe(true);
    expect(target.types).toBe(target.default.replace(/\.js$/, ".d.ts"));
  }
  expect(() => fromAvionics.resolve("avionics/internal")).toThrow(/not defined by "exports"/);
});
