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
import canvas from "../src/layout/canvas.css?raw";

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

it("keeps the compact chrome and GitHub Dark work surfaces in sync", () => {
  expect(design).toContain("--bg-sidebar: #010409");
  expect(design).toContain("--bg-canvas: #0d1117");
  expect(design).toContain("--panel-radius: 5px");
  expect(studio).toMatch(/\.studio-header\s*\{[^}]*height:\s*32px/);
});

it("lets model usage scroll and adapt to its dock width", () => {
  expect(usage).toMatch(
    /\.usage-panel\s*\{[^}]*container: usage \/ inline-size;[^}]*min-height: 0;[^}]*overflow: auto;/,
  );
});

it("limits hover-only canvas controls to wide layouts", () => {
  expect(canvas).toMatch(
    /@media \(hover: hover\) and \(pointer: fine\) and \(width >= 760px\)\s*\{[^{}]*\.canvas-group[^{}]*\.canvas-tool[^{}]*\{\s*opacity: 0;/,
  );
});
