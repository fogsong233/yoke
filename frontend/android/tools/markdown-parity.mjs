// Run with Node 22.18+ after npm ci. Refresh Android expectations with the web pipeline.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const web = readFileSync(new URL("../../webview/src/chat/mdSource.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(web, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { prepareSource } = await import("data:text/javascript," + encodeURIComponent(outputText));

const resolve = createRequire(new URL("../../webview/package.json", import.meta.url)).resolve;
const load = (name) => import(pathToFileURL(resolve(name)));
const { unified } = await load("unified");
const parser = unified();
for (const name of ["remark-parse", "remark-gfm", "remark-cjk-friendly", "remark-math"]) {
  parser.use(
    (await load(name)).default,
    name === "remark-math" ? { singleDollarTextMath: false } : {},
  );
}

// Inputs from frontend/webview/tests/mdSource.test.ts and markdown.test.tsx.
const samples = [
  "area $\\pi r^2$ here",
  "$x$",
  "$a + b$ and $O(n log n)$",
  "长度为$n$的数组",
  "SiO$_2$ at 25$^\\circ$C",
  "0.20$\\sim$0.25 cm$^3$/g",
  "costs $5 and $10",
  "set $HOME and $PATH",
  "path: $T/$d/.clice",
  'rewrite it as "\x24{T:?}"/"\x24{d:?}"',
  '{"$ref": "#/$defs/Node"}',
  ".debug$S section while keeping .debug$T",
  'write "$x$" for inline math',
  "hash(\x24{pkg.version}_\x24{nodeVersion}_\x24{x})",
  "$\\alpha 是角度$",
  "so \\(a_1\\) holds",
  "\\[\nE = mc^2\n\\]",
  "$$x^2$$",
  "a $$x^2$$ b",
  "$$ some text\n\nlater $x$",
  "a\n\n$$\nx\n\nb\n$$\n\nb",
  "costs $5 and $10, run \u0060echo $a$\u0060",
  "~~~sh\r\necho $a$b\r\n~~~\r\n",
  "见 https://github.com/a/b，然后看",
  "https://x.com/path的说明",
  "访问https://x.com/a.。好",
  "www.example.com。下一句",
  "https://a.com，https://b.com/x。",
  "链接：**https://x.com/a**，然后看",
  "这是**粗体。**紧跟",
  "~~删除~~",
  "[中文](https://zh.wikipedia.org/wiki/中文)",
];

function project(node) {
  switch (node.type) {
    case "text":
      return node.value;
    case "inlineMath":
      return "I(" + node.value + ")";
    case "math":
      return "M(" + node.value + ")";
    case "inlineCode":
      return "C(" + node.value + ")";
    case "code":
      return "F(" + node.value + ")";
    case "link":
      return "L(" + node.url + ")";
    case "strong":
      return "B(" + node.children.map(project).join("") + ")";
    case "delete":
      return "S(" + node.children.map(project).join("") + ")";
    default:
      return node.children.map(project).join(node.type === "root" ? "\n" : "");
  }
}
const rows = samples.map((md) => {
  const input = prepareSource(md).text;
  const expected = project(parser.runSync(parser.parse(input)));
  return { md, expected };
});
writeFileSync(
  new URL("../app/src/test/resources/web-markdown.json", import.meta.url),
  JSON.stringify(rows, null, 2) + "\n",
);
