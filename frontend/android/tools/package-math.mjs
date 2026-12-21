import { readFileSync, mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , root, out] = process.argv;
const dist = join(root, "dist");
const css = readFileSync(join(dist, "katex.min.css"), "utf8").replace(
  /src:url\((fonts\/[^)]+\.woff2)\)[^;}]+/g,
  (_, file) =>
    "src:url(data:font/woff2;base64," +
    readFileSync(join(dist, file)).toString("base64") +
    ') format("woff2")',
);
if (css.includes("url(fonts/") || !css.includes("data:font/woff2"))
  throw Error("Incomplete KaTeX font bundle");
const js = readFileSync(join(dist, "katex.min.js"), "utf8");
const render = readFileSync(new URL("./math-renderer.js", import.meta.url), "utf8");
mkdirSync(out, { recursive: true });
copyFileSync(join(root, "LICENSE"), join(out, "katex-LICENSE.txt"));
writeFileSync(
  join(out, "math.html"),
  [
    "<!doctype html><meta charset=utf-8>",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:\">",
    "<style>" + css + "</style><body><script>",
    js,
    "\n</script><script>",
    render,
    "</script>",
  ].join(""),
);
