/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import html from "../index.html?raw";
import { brandPage, manifest } from "../manifest";
import { BRAND_NAME } from "../src/core/brand";
import { PHONE } from "../src/viewport/viewport";

// The install-to-home-screen path is all static metadata; keep it from
// silently regressing.
const icons = import.meta.glob("../public/icons/*.png");

describe("PWA metadata", () => {
  it("paints the device default only while the app root is empty", () => {
    const page = new DOMParser().parseFromString(html, "text/html");
    const css = page.querySelector("style")!.textContent;
    expect(css).toContain(`@media ${PHONE}`);
    const paint = (mobile: boolean) =>
      Array.from(css.matchAll(/([^{}]+)\{\s*background:\s*(#[\da-f]+);\s*\}/g))
        .filter((m) => mobile || m.index < css.indexOf("@media"))
        .filter((m) => page.documentElement.matches(m[1].trim()))
        .at(-1)?.[2];
    expect(paint(false)).toBe("#181818");
    expect(paint(true)).toBe("#f5f5fd");
    page.documentElement.dataset.theme = "workbench";
    expect(paint(true)).toBe("#f5f5fd");
    page.getElementById("root")!.append(page.createElement("main"));
    expect(paint(false)).toBeUndefined();
    expect(paint(true)).toBeUndefined();
  });

  it("uses one name for the browser title and both installation paths", () => {
    const page = brandPage(html);
    expect(page).toContain(`<title>${BRAND_NAME}</title>`);
    expect(page).toContain(`name="apple-mobile-web-app-title" content="${BRAND_NAME}"`);
    expect(manifest.name).toBe(BRAND_NAME);
    expect(manifest.short_name).toBe(BRAND_NAME);
  });

  it("declares the manifest, iOS standalone metas and touch icon", () => {
    expect(html).toContain('rel="manifest" href="manifest.webmanifest"');
    expect(html).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(html).toContain(
      'name="apple-mobile-web-app-status-bar-style" content="black-translucent"',
    );
    expect(html).toContain('rel="apple-touch-icon" href="icons/apple-touch-icon.png"');
    expect(html).toContain("viewport-fit=cover");
  });

  it("ships a standalone manifest with relative paths and both icons", () => {
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("./");
    const shipped = Object.keys(icons).map((k) => k.replace("../public/", ""));
    for (const icon of manifest.icons) expect(shipped).toContain(icon.src);
    expect(shipped).toContain("icons/apple-touch-icon.png");
  });
});
