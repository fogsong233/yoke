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

it("opens the portable workspace library without importing a center or its HTTP listener", () => {
  const { files } = graph("service/src/node/execution.ts");
  expect(files).toContain("service/src/node/library/library.ts");
  expect(files).toContain("service/src/workspace/local.ts");
  const library = graph("service/src/node/library/library.ts");
  for (const monitor of ["quota", "system"])
    expect(library.files).not.toContain("service/src/node/" + monitor + ".ts");
  expect(files.filter((f) => /^(cloudflare|service\/src\/server)\//.test(f))).toEqual([]);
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
