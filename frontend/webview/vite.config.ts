import * as fs from "fs";
import * as path from "path";
import { createRequire } from "module";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { webAppFrameHeaders, webAppFramePath } from "yoke-wire/protocol/web-app-frame";
import { brandPage, manifest } from "./manifest";

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const pdfjsDirs = [
  { src: path.join(pdfjsRoot, "cmaps"), dest: "pdfjs/cmaps" },
  { src: path.join(pdfjsRoot, "standard_fonts"), dest: "pdfjs/standard_fonts" },
];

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

function pdfjsAssetMiddleware(
  req: { url?: string },
  res: {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(body?: Buffer): void;
  },
  next: () => void,
) {
  const urlPath = req.url?.split("?")[0] ?? "";
  for (const dir of pdfjsDirs) {
    const prefix = `/${dir.dest}/`;
    if (!urlPath.startsWith(prefix)) continue;
    const rel = path.basename(decodeURIComponent(urlPath.slice(prefix.length)));
    const file = path.join(dir.src, rel);
    if (file.startsWith(dir.src + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.setHeader(
        "Content-Type",
        rel.endsWith(".bcmap") ? "application/octet-stream" : "application/octet-stream",
      );
      res.end(fs.readFileSync(file));
      return;
    }
  }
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
      name: "pdfjs-assets",
      configureServer(server) {
        server.middlewares.use(pdfjsAssetMiddleware);
      },
      configurePreviewServer(server) {
        server.middlewares.use(pdfjsAssetMiddleware);
      },
      generateBundle() {
        for (const dir of pdfjsDirs) {
          if (!fs.existsSync(dir.src)) continue;
          for (const entry of fs.readdirSync(dir.src)) {
            const full = path.join(dir.src, entry);
            if (!fs.statSync(full).isFile()) continue;
            if (dir.dest.endsWith("cmaps") && !entry.endsWith(".bcmap")) continue;
            this.emitFile({
              type: "asset",
              fileName: `${dir.dest}/${entry}`,
              source: fs.readFileSync(full),
            });
          }
        }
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
