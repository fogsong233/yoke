import { BRAND_NAME } from "./src/core/brand";

export const manifest = {
  name: BRAND_NAME,
  short_name: BRAND_NAME,
  description: "Multi-agent orchestration panel",
  start_url: "./",
  scope: "./",
  display: "standalone",
  orientation: "any",
  background_color: "#282c34",
  theme_color: "#21252b",
  icons: [
    { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
    {
      src: "icons/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any maskable",
    },
  ],
};

export function brandPage(html: string) {
  const title = BRAND_NAME.replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
  return html.replaceAll("__APP_NAME__", () => title);
}
