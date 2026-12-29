/// <reference types="vite/client" />
import { expect, it } from "vitest";
import devices from "../src/devices/device-picker.css?raw";
import plugins from "../src/plugin/plugin.css?raw";
import previews from "../src/panels/previews.css?raw";
import usage from "../src/usage/usage.css?raw";
import design from "../src/ui/design.css?raw";
import dialogs from "../src/ui/dialogs.css?raw";
import settings from "../src/workspace/settings.css?raw";
import stream from "../src/chat/stream.css?raw";
import studio from "../src/studio/studio.css?raw";

it("keeps the current picker, embeds, canvas dialogs and appearance controls free of retired branches", () => {
  expect(devices).toContain(".device-online::before");
  expect(devices).toContain(".device-search");
  expect(plugins).toContain(".plugin-chat-embed");
  expect(previews).toContain(".canvas-content .dialog-overlay");
  expect(previews).toContain(".canvas-content .btn-primary:enabled");
  expect(design).toContain('.appearance-segment button[aria-pressed="true"]');
  expect(dialogs).toContain(".ui-select");
  expect(settings).toContain(".settings-dialog");
  expect(stream).toContain(".yoke-turn-rail");
  const rules = [devices, plugins, previews, design, dialogs, settings, stream].join("\n");
  for (const selector of [
    ".appearance-field",
    ".appearance-reset",
    ".yoke-step-meta",
    ".yoke-thought-toggle",
    ".yoke-clip",
    ".ui-input",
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

it("uses the responsive slot for both the gesture and collapsed perspective widths", () => {
  expect(studio).toContain("--perspective-slot: 34px");
  expect(studio).toContain("--perspective-slot: 30px");
  expect(studio).toContain("width: var(--perspective-slot)");
});

it("uses a more specific rule than the generic popover for Usage padding", () => {
  expect(usage).toMatch(/\.ui-popover\.usage-details\s*\{[^}]*padding:\s*10px 12px 12px;/);
});
