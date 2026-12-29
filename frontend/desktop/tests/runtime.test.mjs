import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopDriver } from "../../../node/src/desktop/driver";
import { DeviceSurfaces } from "../../../node/src/surface/devices";
import { ExecutionNode } from "../../../node/src/execution";
import { LocalCenter } from "../../../server/local/center";
import { parseConfig } from "../../../server/local/config/config";
import { changeDesktop } from "../../../scripts/desktop/access";
import { preflight } from "../../../scripts/desktop/preflight";
import { profile } from "../../../scripts/desktop/profile";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "desktop-permissions-"));
  const file = join(root, "config.toml");
  vi.stubEnv("LOCALAPPDATA", root);
  vi.stubEnv("XDG_CONFIG_HOME", root);
  return { root, file };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("rejects missing, malformed, inaccessible and unsafe profiles before binding", ({
  onTestFinished,
}) => {
  const { root, file } = fixture();
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  expect(() => preflight(file, true)).toThrow();
  expect(preflight(file, false)).toBe("ok");
  writeFileSync(file, "[invalid");
  expect(() => preflight(file, true)).toThrow();
  writeFileSync(file, '[server]\nenabled=true\nhost="0.0.0.0"\n');
  expect(preflight(file, true)).toBe("unsafe");
  writeFileSync(file, '[storage]\ndata_dir="config.toml"\n');
  expect(() => preflight(file, true)).toThrow();
});

it.each([ExecutionNode, LocalCenter])(
  "revokes active desktop access before replying, even on invalid config for %s",
  async (Runtime) => {
    const { root, file } = fixture();
    const controller = new AbortController();
    const state = parseConfig(
      profile({
        mode: "local",
        execute: true,
        username: "owner",
        password: "password-for-test",
        desktop: true,
      }),
    );
    const events = [];
    vi.spyOn(DesktopDriver, "probe").mockReturnValue(true);
    const open = vi.spyOn(DesktopDriver, "open").mockRejectedValue(Error("no real driver"));
    const surfaces = new DeviceSurfaces(
      root,
      "local",
      state.liveBrowser,
      controller.signal,
      (event) => events.push(event),
      () => {},
    );
    try {
      const { promise, resolve } = Promise.withResolvers();
      const close = vi.fn(() => promise);
      const desktop = surfaces.entries.get("desktop:primary");
      desktop.driver = Promise.resolve({ close });
      const runtime = Object.assign(Object.create(Runtime.prototype), {
        config: state,
        localSurface: surfaces,
        surface: surfaces,
      });
      writeFileSync(file, "[invalid");
      const reply = vi.fn();
      const task = changeDesktop(file, runtime, false).then(reply);
      expect(runtime.desktopEnabled).toBe(false);
      expect(surfaces.media).toBe(false);
      expect(surfaces.entries.has("browser:default")).toBe(true);
      expect(() => surfaces.handle({ surfaceId: "desktop:primary" })).toThrow("unavailable");
      await Promise.resolve();
      expect(close).toHaveBeenCalledOnce();
      expect(reply).not.toHaveBeenCalled();
      resolve();
      await task;
      expect(reply).toHaveBeenCalledWith("save_failed");
      expect(readFileSync(file, "utf8")).toBe("[invalid");
      expect(open).not.toHaveBeenCalled();
      expect(events.length).toBeGreaterThan(0);
    } finally {
      controller.abort();
      surfaces.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("does not acknowledge a failed shutdown, and rolls back a rejected enable", async ({
  onTestFinished,
}) => {
  const { root, file } = fixture();
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const raw = profile({
    mode: "local",
    execute: true,
    username: "owner",
    password: "password-for-test",
  });
  writeFileSync(file, raw);
  const runtime = {
    desktopEnabled: false,
    setDesktop: vi.fn().mockRejectedValueOnce(Error("Shutdown failed")),
  };
  await expect(changeDesktop(file, runtime, false)).rejects.toThrow("Shutdown failed");
  const disabled = readFileSync(file, "utf8");
  runtime.setDesktop.mockRejectedValueOnce(Error("Enable failed"));
  expect(await changeDesktop(file, runtime, true)).toBe("runtime_rejected");
  expect(runtime.setDesktop).toHaveBeenLastCalledWith(false);
  expect(readFileSync(file, "utf8")).toBe(disabled);
});
