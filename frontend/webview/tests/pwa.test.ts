/// <reference types="vite/client" />
import { runInNewContext } from "node:vm";
import { describe, it, expect } from "vitest";
import html from "../index.html?raw";
import { brandPage, manifest } from "../manifest";
import { BRAND_NAME } from "../src/core/brand";
import palette from "../src/ui/design.css?raw";

// The install-to-home-screen path is all static metadata; keep it from
// silently regressing.
const icons = import.meta.glob(["../public/icons/*.png", "../public/yoke-icon.svg"]);

describe("PWA metadata", () => {
  it.each([
    [390, '{"theme":"dark"}', true, "dark"],
    [1440, '{"theme":"light"}', false, "light"],
    [390, '{"theme":"bloom","night":true}', true, "dark"],
    [1440, '{"theme":"bloom"}', false, "light"],
    [390, null, false, "dark"],
    [1440, "broken", true, "light"],
  ] as const)("paints the Studio rail at %dpx for preference %s", (width, stored, light, theme) => {
    const page = new DOMParser().parseFromString(html, "text/html");
    const css = page.querySelector("style")!.textContent;
    const script = page.querySelector("script")!.textContent;
    const browser = {
      innerWidth: width,
      matchMedia: (query: string) => ({
        matches: query === "(prefers-color-scheme: light)" && light,
      }),
    };
    const settings = {
      getItem: (key: string) => (key === "agent-team.appearance" ? stored : null),
    };
    runInNewContext(script, { window: browser, document: page, localStorage: settings });
    const color = theme === "light" ? "#eff1f4" : "#0d1117";
    expect(palette).toContain(["--bg-rail:", color].join(" "));
    expect(page.documentElement.dataset.theme).toBe(theme);
    expect(page.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content).toBe(color);
    expect(css).not.toContain("@media");
    const paint = () =>
      Array.from(css.matchAll(/([^{}]+)\{\s*background:\s*(#[\da-f]+);\s*\}/g))
        .filter((m) => page.documentElement.matches(m[1].trim()))
        .at(-1)?.[2];
    expect(paint()).toBe(color);
    page.getElementById("root")!.append(page.createElement("main"));
    expect(paint()).toBeUndefined();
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
    expect(html).toContain('rel="icon" type="image/svg+xml" sizes="any" href="yoke-icon.svg"');
    expect(html).toContain("viewport-fit=cover");
  });

  it("ships a standalone manifest with relative paths and separate maskable artwork", () => {
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("./");
    expect(manifest.background_color).toBe("#0d1117");
    expect(manifest.theme_color).toBe(manifest.background_color);
    expect(manifest.name).toBe("Yoke");
    expect(manifest.icons).toContainEqual({
      src: "icons/icon-maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    });
    const shipped = Object.keys(icons).map((k) => k.replace("../public/", ""));
    for (const icon of manifest.icons) expect(shipped).toContain(icon.src);
    expect(shipped).toContain("icons/apple-touch-icon.png");
  });
});
