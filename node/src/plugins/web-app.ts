import { posix } from "node:path";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import {
  webAppAssetTypes,
  webAppBundle,
  type PluginManifest,
} from "agent-team-wire/protocol/plugin";
import type { Package } from "./snapshot";

type WebApp = Extract<NonNullable<PluginManifest["views"]>[number], { kind: "web_app" }>;

export function webAssetType(file: string) {
  const extension = posix.extname(file).toLowerCase();
  if (Object.hasOwn(webAppAssetTypes, extension))
    return webAppAssetTypes[extension as keyof typeof webAppAssetTypes];
}

export function webAssets(pkg: Package, view: WebApp) {
  const [, directory] = view.entry.split("/");
  const prefix = "widgets/" + directory + "/";
  const assets = Object.fromEntries(
    Object.entries(pkg.files)
      .filter(([file]) => file.startsWith(prefix) && webAssetType(file))
      .map(([file, body]) => [file.slice(prefix.length), body]),
  );
  const entry = view.entry.slice(prefix.length);
  if (!Object.hasOwn(assets, entry)) throw Error("Missing web app entry: " + view.entry);
  return webAppBundle.parse({ entry, assets });
}

export function validateWebApp(pkg: Package, view: WebApp) {
  const { entry, assets } = webAssets(pkg, view);
  const read = (file: string) => Buffer.from(assets[file], "base64").toString("utf8");
  const local = (from: string, value: string, type?: string) => {
    const specifier = value.trim();
    const target = posix.normalize(posix.join(posix.dirname(from), specifier));
    if (
      !/^(?:\.{1,2}\/)*[\w-][\w./-]*$/.test(specifier) ||
      !Object.hasOwn(assets, target) ||
      (type && webAssetType(target) !== type)
    ) {
      throw Error("Web app references must use approved local assets: " + from);
    }
  };
  const css = (body: string, from: string) => {
    const rules = body.replace(/\/\*[\s\S]*?\*\//g, "");
    if (/@import\b/i.test(rules))
      throw Error("Web apps load local CSS with stylesheet links: " + from);
    for (const [, quoted, single, bare] of rules.matchAll(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]+))\s*\)/gi,
    )) {
      const url = quoted ?? single ?? bare;
      if (url && !url.startsWith("#")) local(from, url);
    }
  };
  const visit = (node: DefaultTreeAdapterTypes.Node, from: string) => {
    if ("tagName" in node) {
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      const src = attrs.get("src");
      const href = attrs.get("href");
      if (node.tagName === "script" && src !== undefined) local(from, src, "text/javascript");
      if (node.tagName === "link") {
        if (attrs.get("rel")?.toLowerCase() !== "stylesheet" || !href)
          throw Error("Web app link elements must point to a local stylesheet: " + from);
        local(from, href, "text/css");
      }
      if (
        attrs.has("srcset") ||
        attrs.has("ping") ||
        attrs.has("srcdoc") ||
        node.attrs.some(({ name }) => name.startsWith("on"))
      ) {
        throw Error("Web apps use local image sources and script event listeners: " + from);
      }
      if (node.tagName === "base" || (node.tagName === "meta" && attrs.has("http-equiv")))
        throw Error("Web apps cannot change document policy or navigation: " + from);
      for (const { name, value } of node.attrs) {
        if (
          ["src", "poster", "background", "data", "action", "formaction", "cite"].includes(name) &&
          value
        )
          local(from, value);
        if (name === "href" && value && !value.startsWith("#")) local(from, value);
        if (name === "style" || /url\(/i.test(value)) css(value, from);
      }
      if (node.tagName === "style")
        for (const child of node.childNodes) if ("value" in child) css(child.value, from);
      if ("content" in node) visit(node.content, from);
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, from);
  };
  for (const file of Object.keys(assets)) {
    const type = webAssetType(file);
    if (type === "text/html" || type === "image/svg+xml") visit(parse(read(file)), file);
    if (type === "text/css") css(read(file), file);
  }
  const ids = view.actions ?? [];
  if (
    new Set(ids).size !== ids.length ||
    ids.some((id) => !pkg.manifest.actions?.some((action) => action.id === id))
  ) {
    throw Error("Web app actions must be unique IDs from [[actions]]: " + view.id);
  }
  const origins = view.allow_origins ?? [];
  if (new Set(origins).size !== origins.length) {
    throw Error("Web app allow_origins must not contain duplicates: " + view.id);
  }
  return entry;
}
