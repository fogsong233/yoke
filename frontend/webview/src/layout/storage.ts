import { z } from "zod";
import { readSetting, writeSetting } from "../core/settings";
import { reference, type Tab } from "./content";
import { groups, refocus, type Layout, type Node } from "./model";

const key = "agent-team.studio.layouts";
const entry = z.object({
  content: z.union([
    reference,
    z
      .object({ kind: z.literal("devices") })
      .transform(() => ({ kind: "panel", panel: "devices" }) as const),
  ]),
  active: z.boolean(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
});
const node = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("group"),
    focused: z.boolean(),
    tabs: z.array(entry.nullable().catch(null)),
  }),
  z.object({
    kind: z.literal("split"),
    axis: z.enum(["x", "y"]),
    ratio: z.number().min(0).max(1),
    fixed: z.number().finite().optional(),
    a: z.unknown(),
    b: z.unknown(),
  }),
]);
const saved = z.object({ scope: z.string(), root: z.unknown(), maximized: z.boolean() });
type Saved = z.infer<typeof saved>;

function restore(data: Saved): Layout | undefined {
  let next = 0;
  let focus: number | undefined;
  function decode(raw: unknown, depth: number): Node | undefined {
    if (depth > 32) return;
    const parsed = node.safeParse(raw);
    if (!parsed.success) return;
    const value = parsed.data;
    if (value.kind === "split") {
      const a = decode(value.a, depth + 1);
      const b = decode(value.b, depth + 1);
      if (!a || !b) return a ?? b;
      return { ...value, id: next++, a, b };
    }
    const id = next++;
    const tabs: Tab[] = [];
    let active: string | undefined;
    for (const item of value.tabs) {
      if (!item) continue;
      const tab = { ...item.content, id: String(next++), pinned: item.pinned, hidden: item.hidden };
      tabs.push(tab);
      if (item.active && !tab.hidden) active = tab.id;
    }
    if (!tabs.length && value.tabs.length) return;
    if (value.focused) focus = id;
    return { kind: "group", id, tabs, active: active ?? tabs.find((t) => !t.hidden)?.id };
  }
  const root = decode(data.root, 0);
  if (!root) return;
  return refocus({
    root,
    next,
    focus: focus ?? groups(root)[0].id,
    maximized: root.kind === "split" && data.maximized,
  });
}

export function readLayouts() {
  const layouts = new Map<string, Layout>();
  try {
    const items = z.array(saved.nullable().catch(null)).parse(JSON.parse(readSetting(key) ?? "[]"));
    for (const item of items) {
      if (!item) continue;
      const layout = restore(item);
      if (layout) layouts.set(item.scope, layout);
    }
  } catch {
    return layouts;
  }
  return layouts;
}

function encode(node: Node, focus: number): unknown {
  if (node.kind === "split") {
    return {
      kind: node.kind,
      axis: node.axis,
      ratio: node.ratio,
      fixed: node.fixed,
      a: encode(node.a, focus),
      b: encode(node.b, focus),
    };
  }
  const tabs = node.tabs.map((tab) => {
    if (tab.kind === "trace" || tab.kind === "search") return null;
    const parsed = entry.safeParse({
      content: tab,
      active: tab.id === node.active,
      pinned: tab.pinned,
      hidden: tab.hidden,
    });
    return parsed.success ? parsed.data : null;
  });
  return { kind: node.kind, focused: node.id === focus, tabs };
}

export function saveLayouts(layouts: Map<string, Layout>) {
  const items: Saved[] = [];
  for (const [scope, layout] of layouts) {
    items.push({ scope, maximized: layout.maximized, root: encode(layout.root, layout.focus) });
  }
  writeSetting(key, JSON.stringify(items));
}
