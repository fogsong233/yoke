import path from "node:path";
import { buildSync } from "esbuild";
import ts from "typescript";
import { expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");

function graph(entry: string, platform: "node" | "browser" = "node") {
  const { inputs } = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    alias: { "yoke-wire": "./wire/src" },
    bundle: true,
    platform,
    packages: "external",
    write: false,
    metafile: true,
  }).metafile;
  return {
    files: Object.keys(inputs),
    external: Object.values(inputs).flatMap(({ imports }) =>
      imports.filter((i) => i.external).map((i) => i.path),
    ),
  };
}

it("enforces the module boundaries for value and type imports", () => {
  const layers = {
    "avionics/src": [],
    "wire/src": [],
    "node/src": ["wire/src"],
    "server/core": ["wire/src"],
    "server/local": ["server/core", "wire/src"],
    "server/cloudflare": ["server/core", "wire/src"],
    "frontend/webview/src": ["wire/src"],
  };
  const avionicsExports = new Set(["avionics", "avionics/compat", "avionics/models"]);
  const violations: string[] = [];
  for (const [dir, allowed] of Object.entries(layers)) {
    const owners = [dir, ...allowed];
    const sources = ts.sys.readDirectory(
      path.join(root, dir),
      [".ts", ".tsx"],
      ["**/*.test.ts", "**/*.test-worker.ts"],
    );
    for (const file of sources) {
      for (const { fileName: id } of ts.preProcessFile(ts.sys.readFile(file)!, true, true)
        .importedFiles) {
        if (dir === "node/src" && avionicsExports.has(id)) continue;
        if (dir === "wire/src" && id === "#device-kernel") continue;
        const target = id.startsWith(".")
          ? path.relative(root, path.resolve(path.dirname(file), id)).replaceAll(path.sep, "/")
          : id.startsWith("yoke-wire/")
            ? "wire/src/" + id.slice("yoke-wire/".length)
            : undefined;
        if (
          id === "avionics" ||
          id.startsWith("avionics/") ||
          (target !== undefined && !owners.some((owner) => target.startsWith(owner + "/"))) ||
          (dir === "wire/src" && target === undefined && id !== "zod")
        )
          violations.push(path.relative(root, file) + " → " + id);
      }
    }
  }
  expect(violations).toEqual([]);
});

it("selects file targets using only path helpers and the shared Wasm kernel", () => {
  const { files, external } = graph("frontend/webview/src/core/file-target.ts", "browser");
  expect(external).toEqual([]);
  expect(files.sort()).toEqual([
    "frontend/webview/src/core/file-path.ts",
    "frontend/webview/src/core/file-target.ts",
    "wire/src/kernel/embedded.ts",
    "wire/src/kernel/runtime.ts",
  ]);
});

it("keeps search coordination out of device files and metadata lookup out of browser grants", () => {
  const coordinator = graph("server/core/search/device.ts");
  expect(coordinator.files.filter((f) => !f.startsWith("server/core/"))).toEqual([]);
  expect(coordinator.external).toEqual([]);
  const local = graph("node/src/metadata-search.ts");
  expect(local.files.filter((f) => !f.startsWith("node/src/")).sort()).toEqual([
    "wire/src/kernel/storage-names.ts",
    "wire/src/state-names.ts",
  ]);
  expect(local.files).not.toContain("node/src/shares.ts");
  expect(local.files.filter((f) => f.startsWith("node/src/transfer/"))).toEqual([]);
  expect(
    local.external.filter((id) => !["node:fs", "node:fs/promises", "node:path"].includes(id)),
  ).toEqual([]);
});

it("shares the device connection pool without coupling surfaces to file transfers", () => {
  const surfaces = graph("node/src/surface/devices.ts");
  const files = graph("node/src/transfer/endpoint.ts");
  for (const bundle of [surfaces, files])
    expect(bundle.files).toContain("node/src/transport/device-pool.ts");
  expect(
    surfaces.files.filter((f) => /^node\/src\/(transfer\/|scoped-folder\.ts)/.test(f)),
  ).toEqual([]);
  expect(files.files.filter((f) => /^node\/src\/(surface|browser|desktop)\//.test(f))).toEqual([]);
});

it("evaluates permission rules without loading project, transport or storage adapters", () => {
  const policy = graph("server/core/permissions/policy.ts", "browser");
  expect(policy.files.filter((f) => !f.startsWith("wire/src/"))).toEqual([
    "server/core/permissions/policy.ts",
  ]);
  expect(policy.external.filter((id) => id !== "zod")).toEqual([]);
});

it("bundles the shared channel and transports for a browser", () => {
  for (const entry of [
    "protocol/channel",
    "protocol/image",
    "transport/center",
    "transport/client",
    "transport/session",
    "transport/ice",
  ]) {
    const { files, external } = graph("wire/src/" + entry + ".ts", "browser");
    expect(files.every((f) => f.startsWith("wire/src/"))).toBe(true);
    expect(external.filter((id) => id !== "zod")).toEqual([]);
  }
  for (const entry of ["server/local/start.ts", "server/cloudflare/worker.ts"]) {
    const { files, external } = graph(entry);
    expect(files).toEqual(
      expect.arrayContaining(["wire/src/transport/center.ts", "wire/src/transport/ice.ts"]),
    );
    expect(files).not.toContain("wire/src/transport/peer.ts");
    expect(external).not.toContain("@roamhq/wrtc");
  }
  const browser = graph("frontend/webview/src/transport/peer-transfer.ts", "browser");
  expect(browser.files).toContain("wire/src/transport/client.ts");
  expect(browser.files).not.toContain("wire/src/transport/ice.ts");
  expect(browser.files).not.toContain("frontend/webview/src/surface/transport.ts");
  expect(browser.external).toEqual([]);
  expect(graph("scripts/start-node.ts").external).toContain("@roamhq/wrtc");
});

it("opens the portable workspace library without a center or HTTP listener in the node build", () => {
  const { files } = graph("scripts/start-node.ts");
  expect(files).toContain("server/local/library/library.ts");
  expect(files).toContain("server/local/workspace/local.ts");
  expect(
    files.filter((f) =>
      /^server\/(?:cloudflare\/|(?:core|local)\/center\.ts|local\/http\.ts)/.test(f),
    ),
  ).toEqual([]);
  const library = graph("server/local/library/library.ts");
  expect(library.files.filter((f) => /^(node|avionics)\//.test(f))).toEqual([]);
});

it("shares the center across both server builds and keeps execution and native adapters out of the Worker", () => {
  const local = graph("server/local/start.ts");
  const cf = graph("server/cloudflare/worker.ts");
  for (const { files, external } of [local, cf]) {
    expect(files).toEqual(
      expect.arrayContaining([
        "server/core/center.ts",
        "server/core/remote.ts",
        "server/core/libraries.ts",
        "server/core/project/manager.ts",
        "server/core/project/tool-permissions.ts",
        "server/core/permissions/service.ts",
        "server/core/surface/router.ts",
        "server/core/surface/delegate.ts",
        "server/core/transport/browser-peers.ts",
        "wire/src/protocol/channel.ts",
      ]),
    );
    expect(files.filter((f) => /^(node|avionics)\//.test(f))).toEqual([]);
    expect(
      external.filter((id) =>
        /^(?:avionics(?:\/|$)|@(anthropic-ai|cursor|qodercn-ai|openai)\/)/.test(id),
      ),
    ).toEqual([]);
  }
  expect(local.files).toContain("server/local/workspace/local.ts");
  expect(cf.files.filter((f) => f.startsWith("server/local/"))).toEqual([]);
  expect(
    cf.external.filter((id) =>
      /^(?:node:)?(?:child_process|fs|net|sqlite|ffi|worker_threads|ws)(?:\/|$)/.test(id),
    ),
  ).toEqual([]);
});
