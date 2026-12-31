import esbuild from "esbuild";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = process.argv.includes("--node")
  ? "node"
  : process.argv.includes("--server")
    ? "server"
    : "combined";
const outdir = target === "combined" ? "dist" : "dist/" + target;
const entries = {
  combined: ["server", "scripts/start-combined.ts"],
  node: ["node", "scripts/start-node.ts"],
  server: ["server", "server/local/start.ts"],
};
const sdk = [
  "@roamhq/wrtc",
  "@anthropic-ai/claude-agent-sdk",
  "@cursor/sdk",
  "@qodercn-ai/qodercn-agent-sdk",
];

function writePackage() {
  if (target === "combined") return;
  const dependencies = {};
  const pkg = {
    name: "yoke-" + target,
    private: true,
    type: "commonjs",
    engines: { node: ">=26" },
    scripts: { start: "node " + target + ".js" },
    dependencies,
  };
  if (target === "node") {
    const { packages, lockfileVersion } = JSON.parse(
      readFileSync(join(root, "package-lock.json"), "utf8"),
    );
    for (const name of [
      "@roamhq/wrtc",
      "@anthropic-ai/claude-agent-sdk",
      "@qodercn-ai/qodercn-agent-sdk",
      "chrome-devtools-mcp",
      "koffi",
    ]) {
      dependencies[name] = packages["node_modules/" + name].version;
    }
    packages[""] = pkg;
    writeFileSync(
      join(root, outdir, "package-lock.json"),
      JSON.stringify({ name: pkg.name, lockfileVersion, requires: true, packages }),
    );
    cpSync(join(root, "skills/browser-control"), join(root, outdir, "skills/browser-control"), {
      recursive: true,
    });
  }
  writeFileSync(join(root, outdir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}

const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const [name, entry] = entries[target];
const build = {
  absWorkingDir: root,
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node26",
  sourcemap: true,
  minify: false,
  // The search index runs in a worker thread of its own (history-service.ts).
  entryPoints: {
    [name]: entry,
    ...(target === "node" && { storage: "scripts/runtime/location.ts" }),
    "history-worker": "server/local/workspace/history-worker.ts",
    ...(target !== "server" && { "plugin-readonly-worker": "node/src/plugins/readonly-worker.ts" }),
  },
  outdir,
  external: sdk,
};

if (watch) {
  esbuild.context(build).then((ctx) => {
    ctx.watch();
    console.log("Watching for changes...");
  });
} else {
  await esbuild.build(build);
  writePackage();
  console.log(target + " built in " + outdir);
}
