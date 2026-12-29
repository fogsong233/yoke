import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function verifyStudioStyles(webview) {
  const assets = join(webview, "assets");
  const css = readdirSync(assets)
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(assets, name), "utf8"))
    .join("\n");
  assert.match(css, /\.ui-select(?![\w-])/);
  assert.doesNotMatch(
    css,
    /\.(?:appearance-field|appearance-reset|yoke-step-meta|yoke-thought-toggle|yoke-clip|ui-input|conversation-device|workspace-info-bar|plugin-workspace-mark|yoke-search-authorization)(?![\w-])/,
  );
}
