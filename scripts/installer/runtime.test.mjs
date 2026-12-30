import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import TOML from "@iarna/toml";

test(
  "the bundled CLI opens the selected data tree and refuses a second writer",
  { timeout: 90000 },
  async () => {
    const runtime = resolve(process.env.YOKE_TEST_RUNTIME ?? "frontend/desktop/dist/runtime");
    const node = join(runtime, process.platform === "win32" ? "node.exe" : "node");
    const entry = join(runtime, "cli.cjs");
    const cwd = mkdtempSync(join(tmpdir(), "yoke CLI 数据 "));
    const env = {
      HOME: cwd,
      USERPROFILE: cwd,
      LOCALAPPDATA: cwd,
      XDG_CONFIG_HOME: cwd,
      XDG_DATA_HOME: join(cwd, "xdg"),
      YOKE_PORT: "0",
      YOKE_HOST: "127.0.0.1",
      VITEST: "1",
      PATH: "",
      SystemRoot: process.env.SystemRoot,
      TEMP: cwd,
      TMP: cwd,
      TMPDIR: cwd,
    };
    const options = { cwd, env, windowsHide: true };
    function cli(...args) {
      const result = spawnSync(node, [entry, ...args], {
        ...options,
        timeout: 20000,
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.error?.message ?? result.stderr);
      return JSON.parse(result.stdout);
    }
    try {
      const { config_path: file, bootstrap: pointer } = cli("data", "show");
      assert.notEqual(dirname(file), cwd);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(join(cwd, "config.toml"), "not a config");
      writeFileSync(
        file,
        TOML.stringify({
          server: { enabled: true, host: "127.0.0.1" },
          node: { enabled: false },
          storage: { data_dir: "../heavy data" },
        }),
      );
      const data = resolve(dirname(file), "../heavy data");
      const child = spawn(node, [entry, "start"], {
        ...options,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const closed = once(child, "close");
      let diagnostics = "";
      child.stderr.on("data", (chunk) => {
        diagnostics += chunk;
      });
      const timer = setTimeout(() => child.kill(), 40000);
      try {
        let output = "";
        for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
          output += chunk;
          if (output.includes("listening on")) break;
        }
        const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        assert.ok(address, diagnostics);
        const response = await fetch(address, { signal: AbortSignal.timeout(5000) });
        assert.equal(response.status, 200);
        assert.ok(existsSync(join(data, ".yoke-owner.json")));
        assert.ok(!existsSync(join(cwd, ".yoke.lock")));
        assert.ok(existsSync(join(data, ".yoke", "cache", "history.db")));
        for (const args of [["start"], ["upgrade"], ["data", "migrate", join(cwd, "busy")]]) {
          const attempt = spawnSync(node, [entry, ...args], {
            ...options,
            encoding: "utf8",
            timeout: 12000,
          });
          assert.equal(attempt.status, 1, attempt.error?.message ?? attempt.stderr);
          assert.match(attempt.stderr, /in use|Cannot lock/);
        }
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null) child.kill();
        await closed;
      }
      renameSync(join(data, ".yoke"), join(data, ".agent-team"));
      assert.equal(cli("upgrade", "--config", file, "--dry-run").status, "ready");
      assert.ok(existsSync(join(data, ".agent-team", "cache", "history.db")));
      assert.equal(cli("upgrade", "--data-dir", dirname(file)).status, "upgraded");
      assert.equal(cli("upgrade").status, "already-upgraded");
      cli("data", "use", dirname(file));
      assert.deepEqual(TOML.parse(readFileSync(pointer, "utf8")), { config_path: file });
      const next = join(cwd, "moved");
      cli("data", "migrate", next);
      assert.equal(cli("data", "show").data_dir, next);
      assert.equal(TOML.parse(readFileSync(file, "utf8")).storage.data_dir, next);
      assert.deepEqual(TOML.parse(readFileSync(pointer, "utf8")), { config_path: file });
    } finally {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
