import path from "node:path";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

function graph(entry: string) {
  const { inputs } = buildSync({
    absWorkingDir: path.resolve(__dirname, "../../.."),
    entryPoints: [entry],
    bundle: true,
    platform: "node",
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

it("keeps file target selection independent of React and runtime adapters", () => {
  const { files, external } = graph("webview/src/panels/file-target.ts");
  expect(external).toEqual([]);
  expect(files.filter((file) => !file.startsWith("webview/src/") || file.endsWith(".tsx"))).toEqual(
    [],
  );
});

it("keeps search coordination out of device files and metadata lookup out of browser grants", () => {
  const coordinator = graph("service/src/server/core/device-search.ts");
  expect(coordinator.files.filter((f) => !f.startsWith("service/src/server/core/"))).toEqual([]);
  expect(coordinator.external).toEqual([]);
  const local = graph("service/src/node/metadata-search.ts");
  expect(local.files.filter((f) => !f.startsWith("service/src/node/"))).toEqual([]);
  expect(local.files).not.toContain("service/src/node/shares.ts");
  expect(local.files).not.toContain("service/src/node/transfer.ts");
  expect(
    local.external.filter((id) => !["node:fs", "node:fs/promises", "node:path"].includes(id)),
  ).toEqual([]);
});

it("keeps the transport module independent of app and host runtimes", () => {
  for (const entry of ["center", "client", "session", "ice"]) {
    const { files, external } = graph("service/src/transport/" + entry + ".ts");
    expect(files.filter((f) => !f.startsWith("service/src/transport/"))).toEqual([]);
    expect(external.filter((id) => id !== "zod")).toEqual([]);
  }
  for (const entry of ["service/src/server/start.ts", "cloudflare/worker.ts"]) {
    const { files, external } = graph(entry);
    expect(files).toEqual(
      expect.arrayContaining(["service/src/transport/center.ts", "service/src/transport/ice.ts"]),
    );
    expect(files).not.toContain("service/src/transport/peer.ts");
    expect(external).not.toContain("@roamhq/wrtc");
  }
  const browser = graph("webview/src/panels/peer-transfer.ts");
  expect(browser.files).toContain("service/src/transport/client.ts");
  expect(browser.files).not.toContain("service/src/transport/ice.ts");
  expect(browser.external).toEqual([]);
  expect(graph("service/src/node/start.ts").external).toContain("@roamhq/wrtc");
});

it("opens the portable workspace library without importing a center or its HTTP listener", () => {
  const { files } = graph("service/src/node/start.ts");
  expect(files).toContain("service/src/node/library/library.ts");
  expect(files).toContain("service/src/workspace/local.ts");
  const library = graph("service/src/node/library/library.ts");
  for (const monitor of ["quota", "system"])
    expect(library.files).not.toContain("service/src/node/" + monitor + ".ts");
  expect(files.filter((f) => /^(cloudflare|service\/src\/server)\//.test(f))).toEqual([]);
});

it("ships the standalone server without execution adapters or their SDKs", () => {
  const { files, external } = graph("service/src/server/start.ts");
  expect(files).toContain("service/src/server/local/center.ts");
  expect(files).toContain("service/src/server/core/center.ts");
  expect(
    files.filter((f) =>
      /^service\/src\/node\/(session\/|browser\/|execution\.|quota\.|library\/)/.test(f),
    ),
  ).toEqual([]);
  expect(external.filter((id) => /^@(anthropic-ai|cursor|qodercn-ai|openai)\//.test(id))).toEqual(
    [],
  );
});

it("uses one center on both servers and keeps native implementations out of the Worker", () => {
  const local = graph("service/src/server/local/server.ts");
  const cf = graph("cloudflare/worker.ts");
  for (const { files } of [cf, local]) {
    expect(files).toEqual(
      expect.arrayContaining([
        "service/src/server/core/center.ts",
        "service/src/server/core/remote.ts",
        "service/src/server/core/libraries.ts",
        "service/src/project/manager.ts",
        "service/src/protocol/channel.ts",
      ]),
    );
  }
  expect(local.files).toContain("service/src/workspace/local.ts");
  expect(
    cf.files.filter((f) => /^service\/src\/(node\/|server\/local\/|workspace\/local\.ts)/.test(f)),
  ).toEqual([]);
  expect(
    cf.external.filter((id) =>
      /^(?:node:)?(?:child_process|fs|net|sqlite|ffi|worker_threads|ws)(?:\/|$)/.test(id),
    ),
  ).toEqual([]);
});
