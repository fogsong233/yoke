/// <reference types="vite/client" />
import { expect, it } from "vitest";
import devices from "../src/devices/device-picker.css?raw";
import plugins from "../src/plugin/plugin.css?raw";
import previews from "../src/panels/previews.css?raw";
import usage from "../src/usage/usage.css?raw";
import design from "../src/ui/design.css?raw";

it("keeps the current picker, embeds, canvas dialogs and appearance controls free of retired branches", () => {
  expect(devices).toContain(".device-online::before");
  expect(devices).toContain(".device-search");
  expect(plugins).toContain(".plugin-chat-embed");
  expect(previews).toContain(".canvas-content .dialog-overlay");
  expect(previews).toContain(".canvas-content .btn-primary:enabled");
  expect(design).toContain('.appearance-segment button[aria-pressed="true"]');
  const rules = [devices, plugins, previews, design].join("\n");
  for (const selector of [
    ".conversation-device",
    ".workspace-info-bar",
    ".device-dot",
    ".ws-upgrade-btn",
    ".plugin-workspace-mark",
    ".yoke-search-authorization",
    ".appearance-settings select",
  ])
    expect(rules).not.toContain(selector);
});

it("uses a more specific rule than the generic popover for Usage padding", () => {
  expect(usage).toMatch(/\.ui-popover\.usage-details\s*\{[^}]*padding:\s*10px 12px 12px;/);
});
