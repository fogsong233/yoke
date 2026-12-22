import * as fs from "fs";
import * as path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { webAppFrameHeaders, webAppFramePath } from "agent-team-wire/protocol/web-app-frame";
import { brandPage, manifest } from "./manifest";

const outDir = "../../dist/webview";
const fileName = "manifest.webmanifest";
const source = JSON.stringify(manifest);
function frameHeaders(
  req: { url?: string },
  res: { setHeader(name: string, value: string): void },
  next: () => void,
) {
  if (req.url?.split("?")[0] === webAppFramePath)
    for (const [name, value] of Object.entries(webAppFrameHeaders)) res.setHeader(name, value);
  next();
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: "plugin-frame-headers",
      configureServer(server) {
        server.middlewares.use(frameHeaders);
      },
      configurePreviewServer(server) {
        server.middlewares.use(frameHeaders);
      },
    },
    {
      name: "application-identity",
      transformIndexHtml: brandPage,
      configureServer(server) {
        server.middlewares.use("/" + fileName, (_req, res) => {
          res.setHeader("Content-Type", "application/manifest+json");
          res.end(source);
        });
      },
      generateBundle() {
        this.emitFile({ type: "asset", fileName, source });
      },
    },
    (() => {
      let resolvedOutDir = "";
      return {
        // public/replay.jsonl is a local capture for `npm run dev -- ?replay`
        // (real session transcripts); it must never reach the served bundle.
        name: "drop-replay-log",
        apply: "build" as const,
        configResolved(config: { root: string; build: { outDir: string } }) {
          resolvedOutDir = path.resolve(config.root, config.build.outDir);
        },
        closeBundle() {
          fs.rmSync(path.join(resolvedOutDir, "replay.jsonl"), { force: true });
        },
      };
    })(),
  ],
  base: "./",
  // The KaTeX stylesheet and the renderer rehype-katex bundles must be one
  // version: npm installs a copy per dependent.
  resolve: { dedupe: ["katex"] },
  build: {
    outDir,
    emptyOutDir: true,
    // Inlined, the font's small slices would load with the stylesheet
    // whether a page shows their characters or not.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
});
