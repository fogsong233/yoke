import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { headless } from "../../frontend/webview/tests/headless-drivers.mjs";

const root = resolve(import.meta.dirname, "../..");
const setup = join(root, "frontend/desktop/dist/setup");
const screenshots = join(root, ".yoke/desktop/screenshots");

test("desktop onboarding and status with a simulated local command bridge", async (t) => {
  const browser = await headless(process.env.YOKE_DESKTOP_BROWSER ?? "Edge", t);
  await mkdir(screenshots, { recursive: true });
  await browser.viewport(740, 690);
  const fixture = join(root, ".yoke/desktop/preview");
  await mkdir(fixture, { recursive: true });
  for (const file of ["index.html", "setup.css", "yoke-icon.svg"])
    await copyFile(join(setup, file), join(fixture, file));
  const page = (fn) => browser.value(`(${fn})()`);
  function mock() {
    localStorage.setItem("yoke.language", "zh-CN");
    const state = {
      phase: "setup",
      version: "2.0.0 · 模拟数据",
      configured: false,
      bound: false,
      config_path: "Yoke Desktop / config.toml",
      install_dir: "Yoke Desktop",
      running: false,
    };
    window.__TAURI__ = {
      core: {
        invoke(command, options) {
          if (command === "status") return { ...state };
          if (command === "browse") return "D:\\Yoke Data";
          if (command === "bind") {
            window.binding = options;
            if (options.existing) return Promise.reject("missingConfig");
            Object.assign(state, { bound: true, folder: options.folder });
          }
          if (command === "start") {
            window.requested = options.setup;
            Object.assign(state, {
              phase: "online",
              origin: options.setup.url,
              id: options.setup.id,
              execute: true,
              desktop: false,
              running: true,
              configured: true,
              folder: "Yoke Desktop / data",
            });
          }
          if (command === "stop") Object.assign(state, { phase: "stopped", running: false });
          if (command === "desktop")
            return new Promise((resolve) => {
              window.acknowledge = () => {
                state.desktop = options.enabled;
                resolve({
                  enabled: state.desktop,
                  request: 1,
                  outcome: state.desktop ? "applied" : "save_failed",
                });
              };
            });
        },
      },
    };
  }
  await writeFile(
    join(fixture, "setup.js"),
    `(${mock})();\n${await readFile(join(setup, "setup.js"), "utf8")}`,
  );
  await browser.navigate(pathToFileURL(join(fixture, "index.html")).href);
  for (
    let i = 0;
    i < 60 && !(await page(() => document.getElementById("storage")?.hidden === false));
    i++
  )
    await delay(100);
  async function snapshot(name) {
    assert.equal(await page(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(
      await page(() => document.documentElement.scrollHeight <= window.innerHeight),
      true,
    );
    await writeFile(join(screenshots, name + ".png"), await browser.screenshot());
  }
  await page(() => document.getElementById("browse").click());
  await delay(100);
  await snapshot("storage");
  await page(() => document.getElementById("create").click());
  await delay(100);
  assert.deepEqual(await page(() => window.binding), { folder: "D:\\Yoke Data", existing: false });
  assert.equal(await page(() => document.getElementById("setup").hidden), false);
  await snapshot("join");
  await page(() => document.querySelector('input[value="local"]').click());
  await snapshot("local");
  await page(() => document.querySelector('input[value="join"]').click());
  async function rejectDirectory() {
    await page(() => document.getElementById("change").click());
    await delay(100);
    await page(() => document.getElementById("storage").requestSubmit());
    await delay(100);
    assert.match(await page(() => document.getElementById("error").textContent), /config.toml/);
    assert.equal(await page(() => document.getElementById("storage").hidden), true);
  }
  await page(() => {
    document.querySelector('[name="id"]').value = "draft";
  });
  await rejectDirectory();
  assert.equal(await page(() => document.getElementById("setup").hidden), false);
  assert.equal(await page(() => document.querySelector('[name="id"]').value), "draft");
  await page(() => {
    const paste = document.getElementById("paste");
    paste.value = JSON.stringify({
      url: "https://studio.example",
      id: "workstation",
      token: "x".repeat(43),
    });
    paste.dispatchEvent(new Event("input"));
    document.getElementById("setup").requestSubmit();
  });
  await delay(100);
  assert.equal(await page(() => window.requested?.desktop), false);
  assert.equal(await page(() => document.querySelector('[name="token"]').value), "");
  assert.equal(await page(() => document.querySelector("h1").textContent), "服务在线");
  assert.equal(await page(() => document.getElementById("login").offsetHeight), 0);
  await snapshot("online");
  await rejectDirectory();
  assert.equal(await page(() => document.getElementById("toggle").textContent), "停止服务");
  await snapshot("bind-error");
  for (const enabled of [true, false]) {
    await page(() => document.getElementById("desktop").click());
    assert.equal(await page(() => document.getElementById("desktop").checked), !enabled);
    assert.equal(await page(() => document.getElementById("desktop").disabled), true);
    await page(() => window.acknowledge());
    assert.equal(await page(() => document.getElementById("desktop").checked), enabled);
  }
  assert.match(await page(() => document.getElementById("error").textContent), /已停止桌面共享/);
  await snapshot("revoke-unsaved");
  await page(() => document.getElementById("toggle").click());
  await delay(100);
  assert.equal(await page(() => document.querySelector("h1").textContent), "已停止");
});
