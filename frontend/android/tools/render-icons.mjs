// Refresh only when an upstream SVG cannot be represented by Android VectorDrawable.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const browser = process.argv[2];
if (!browser) throw Error("Pass the path to Chromium or Edge");
const names = [
  "file_type_flowgorithm",
  "file_type_opam",
  "file_type_pdf",
  "file_type_wit",
  "file_type_azurepipelines",
  "file_type_cargo",
  "file_type_dbt",
  "file_type_gemini",
  "file_type_lychee",
  "file_type_mailing",
  "file_type_opencode",
  "file_type_oxc",
  "file_type_rolldown",
  "file_type_tsdown",
  "file_type_vite",
  "file_type_vitest",
  "file_type_warp",
  "file_type_yeoman",
  "folder_type_azurepipelines",
  "folder_type_gemini",
  "folder_type_minikube",
  "folder_type_wit",
];
const temp = join(import.meta.dirname, "..", ".gradle", "icon-render");
const webview = join(import.meta.dirname, "..", "..", "webview");
mkdirSync(temp, { recursive: true });
const sources = names.map((name) =>
  readFileSync(join(webview, "public", "file-icons", name + ".svg"), "utf8").replaceAll(
    "\r\n",
    "\n",
  ),
);
const inputs = sources.map((svg) => Buffer.from(svg).toString("base64"));
const page = join(temp, "render.html");
writeFileSync(
  page,
  `<!doctype html><body><script>
Promise.all(${JSON.stringify(inputs)}.map(async base64 => {
  const img = new Image();
  img.src = "data:image/svg+xml;base64," + base64;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, 96, 96);
  if (!ctx.getImageData(0,0,96,96).data.some(v => v)) throw Error("Empty icon");
  return canvas.toDataURL().split(",")[1];
})).then(data => document.body.innerHTML = "<pre>" + JSON.stringify(data) + "</pre>");
</script></body>`,
);
const html = execFileSync(
  browser,
  [
    "--headless",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--user-data-dir=" + join(temp, "profile"),
    "--virtual-time-budget=8000",
    "--dump-dom",
    pathToFileURL(page).href,
  ],
  { encoding: "utf8", timeout: 40000, maxBuffer: 8 * 1024 * 1024 },
);
const images = JSON.parse(html.match(/<pre>(\[.*?\])<\/pre>/)[1]);
const data = names.map((name, i) => [
  name,
  {
    source: createHash("sha256").update(sources[i]).digest("hex"),
    png: images[i],
  },
]);
writeFileSync(
  join(import.meta.dirname, "icon-fallbacks.json"),
  JSON.stringify(Object.fromEntries(data), null, 2) + "\n",
);
