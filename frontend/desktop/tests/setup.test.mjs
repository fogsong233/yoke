// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { chooseLanguage, translatePage } from "../ui/i18n";
import { decode, request, selectMode } from "../ui/pairing.mjs";
import { parseConfig } from "../../../server/local/config/config";
import { desktopAccess, initialConfig, profile } from "../../../scripts/desktop/profile";

const join = { url: "https://example.org", id: "desktop", token: "a".repeat(43) };
const local = {
  mode: "local",
  username: "owner",
  password: "secure-example",
  execute: false,
  desktop: false,
};
let form;

beforeEach(() => {
  const html = readFileSync("ui/index.html", "utf8");
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  form = document.querySelector("#setup");
  chooseLanguage("zh-CN");
  translatePage(document);
});

it("uses the same pairing payload for scanning, pasting and manual entry", () => {
  const value = decode(JSON.stringify({ ...join, execute: false, desktop: true }));
  expect(value).toEqual(join);
  for (const [key, text] of Object.entries(value)) form.elements[key].value = text;
  expect(request(form)).toEqual({ mode: "join", ...join, desktop: false });
  const config = parseConfig(profile(request(form)));
  expect(config.serverEnabled).toBe(false);
  expect(config.liveBrowser.desktop).toBe(false);
  expect(config.node).toMatchObject({
    portable: true,
    enabled: true,
    id: join.id,
    token: join.token,
    url: "wss://example.org/api/node",
  });
  expect(() => decode('{"id":"desk"}')).toThrow();
});

it("explains emergency stop separately for Windows/X11 and Wayland in setup and status", () => {
  for (const section of [form, document.getElementById("status")])
    expect(section.textContent).toMatch(
      /Windows.*X11.*Ctrl \+ Shift \+ F11.*Wayland.*系统共享指示器/,
    );
});

it("keeps local credentials and device tokens separate when switching roles", () => {
  form.elements.token.value = join.token;
  form.elements.mode.value = "local";
  selectMode(form);
  form.elements.username.value = local.username;
  form.elements.password.value = local.password;
  expect(request(form)).toEqual({ ...local, execute: true });
  form.elements.desktop.checked = true;
  expect(parseConfig(profile(request(form))).liveBrowser.desktop).toBe(true);
  form.elements.execute.checked = false;
  selectMode(form);
  expect(request(form)).toEqual(local);
  const config = parseConfig(profile(request(form)));
  expect(config.server.host).toBe("127.0.0.1");
  expect(config.node.enabled).toBe(false);
  expect(() => desktopAccess(profile(local), true)).toThrow();
  expect(config.auth.session_secret).not.toBe(parseConfig(profile(local)).auth.session_secret);
  form.elements.mode.value = "join";
  selectMode(form);
  expect(request(form)).not.toHaveProperty("password");
});

it("updates only the screen permission and preserves registered devices and credentials", () => {
  const initial =
    profile({ ...local, execute: true }) +
    '\n[nodes.worker]\ntoken_sha256="' +
    "b".repeat(64) +
    '"\n';
  const parsed = parseConfig(initial);
  const enabled = desktopAccess(initial, true);
  expect(parseConfig(enabled)).toEqual({
    ...parsed,
    liveBrowser: { ...parsed.liveBrowser, desktop: true },
  });
  expect(parseConfig(desktopAccess(enabled, false))).toEqual(parsed);
});

it.each([
  { url: "http://example.com" },
  { url: "https://example.com/path" },
  { url: "https://example.com/?t=123" },
  { url: "https://user:password@example.com" },
  { id: "local" },
  { id: "../other" },
  { token: "short" },
  { unknown: "ignored?" },
])("rejects invalid setup before persisting any credentials", (invalid) => {
  expect(() => profile({ mode: "join", ...join, ...invalid })).toThrow();
});

it("keeps a remote Studio outside the desktop command capabilities", () => {
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  expect(config.app.security.capabilities).toEqual([
    { identifier: "setup", windows: ["setup"], permissions: [] },
  ]);
  expect(config.app.security.csp).toContain("frame-src 'none'");
});

it("merges the first setup only into an unconfigured storage document", () => {
  const pending = 'storage = { data_dir = "/work/Node Data", install_dir = "/apps/yoke" }';
  const result = initialConfig(pending, local);
  expect(result).toContain("/work/Node Data");
  expect(result).toContain("/apps/yoke");
  expect(parseConfig(result).serverEnabled).toBe(true);
  expect(() => initialConfig(result, local)).toThrow("Already configured");
  expect(() => initialConfig(pending + "\n[auth]\n", local)).toThrow("Already configured");
});
