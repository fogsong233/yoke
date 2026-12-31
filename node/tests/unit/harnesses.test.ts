import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HarnessRuntime, type HarnessConfigs } from "avionics";
import type { ModelOption } from "yoke-wire/presets";
import { harnessModels } from "../../src/harnesses";
import { ModelDiscovery } from "../../src/models";
import { LocalHost } from "../../src/session/host";

it("reserves space for custom ACP models without truncating smaller built-in catalogs", () => {
  const config: HarnessConfigs = Object.fromEntries(
    Array.from({ length: 4 }, (_, i) => [
      `fixture${i}`,
      {
        driver: "acp",
        executable: process.execPath,
        models: Array.from({ length: 64 }, (_, j) => ({ id: `model${j}` })),
      },
    ]),
  );
  const runtime = new HarnessRuntime({ config: () => config });
  const builtin: ModelOption[] = [
    ...Array.from({ length: 300 }, (_, i) => ({
      id: `codex-${i}`,
      label: `Codex ${i}`,
      backend: "codex" as const,
    })),
    { id: "claude", label: "Claude", backend: "claude" },
    { id: "cursor/example", label: "Cursor", backend: "cursor" },
  ];
  const models = harnessModels(runtime, builtin);
  expect(models).toHaveLength(500);
  expect(models.filter((model) => model.backend === "acp")).toHaveLength(256);
  expect(models).toEqual(expect.arrayContaining(builtin.slice(-2)));
});

it("reads the configured Codex model cache without resolving a CLI", async () => {
  const root = mkdtempSync(join(tmpdir(), "yoke-harness-models-"));
  const runtime = new HarnessRuntime({
    config: () => ({ codex: { env: { CODEX_HOME: root }, executable: join(root, "missing") } }),
  });
  const launch = vi.spyOn(runtime, "launch");
  const discovery = new ModelDiscovery({ harness: runtime, autoStart: false });
  try {
    writeFileSync(
      join(root, "models_cache.json"),
      JSON.stringify({ models: [{ slug: "gpt-cache-fixture", visibility: "list" }] }),
    );
    const models = await discovery.refresh({ force: true });
    expect(models.some((model) => model.id === "gpt-cache-fixture")).toBe(true);
    expect(launch).not.toHaveBeenCalled();
  } finally {
    discovery.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("uses an injected session runtime without a CLI and still honors disabled harnesses", async () => {
  const executable = join(tmpdir(), "yoke-missing-claude", "claude");
  let config: HarnessConfigs = {
    claude: {
      executable,
      args: ["--fixture"],
      env: { FIXTURE: "true" },
    },
  };
  const runtime = new HarnessRuntime({ config: () => config });
  await expect(runtime.launchForTurn("claude")).rejects.toThrow("missing_executable");
  await expect(runtime.launchForTurn("claude", { injected: true })).resolves.toMatchObject({
    executable,
    args: ["--fixture"],
    runtimeEnv: { FIXTURE: "true" },
  });
  config = { claude: { ...config.claude, enabled: false } };
  await expect(runtime.launchForTurn("claude", { injected: true })).rejects.toThrow("disabled");
});

it("stopping a pending managed session prevents sending its prompt after installation", async () => {
  const root = mkdtempSync(join(tmpdir(), "yoke-harness-cancel-"));
  const marker = join(root, "launched");
  const executable = process.platform === "win32" ? "fixture.cjs" : "fixture";
  const payload = `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'unexpected spawn');\n`;
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let unblock!: () => void;
  const release = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const runtime = new HarnessRuntime({
    config: () => ({ codex: { mode: "managed" } }),
    directory: join(root, "harnesses"),
    releases: {
      codex: {
        latest: () =>
          Promise.resolve({
            version: "1",
            url: "https://unused.invalid",
            entrypoint: executable,
            sha256: createHash("sha256").update(payload).digest("hex"),
          }),
        async download(_, file) {
          start();
          await release;
          await writeFile(file, payload);
        },
        smoke: async () => {},
      },
    },
  });
  const host = new LocalHost(
    () => {},
    "local",
    "Local",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    runtime,
  );
  try {
    const session = host.createSession("agent", { backend: "codex", cwd: root });
    const sending = session.send("discard this prompt");
    await started;
    expect(await session.interrupt?.()).toBe(true);
    unblock();
    await sending;
    expect(runtime.status("codex").available).toBe(true);
    expect(existsSync(marker)).toBe(false);
  } finally {
    unblock();
    host.destroySession("agent");
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
