import { panelName, type Content, type PanelName, type Tab } from "./content";
import {
  dockSize,
  groups,
  initialLayout,
  refocus,
  selected,
  type Node,
  type Group,
  type Layout,
  type Split,
} from "./model";

// Existing workspaces retain split sizes, ordering, pinning and even parked panels.
function withNewPanels(layout: Layout): Layout {
  const panels = tools(layout.root);
  let next = layout.next;
  let root = layout.root;
  for (const [name, peer] of [
    ["devices", "projects"],
    ["usage", "sessions"],
  ] as const) {
    if (panels.some((t) => t.panel === name)) continue;
    const anchor = panels.find((t) => t.panel === peer);
    if (!anchor) continue;
    const anchorId = anchor.id;
    const tab: Tab = { kind: "panel", panel: name, id: String(next++), hidden: anchor.hidden };
    function insert(node: Node): Node {
      if (node.kind === "group")
        return node.tabs.some((t) => t.id === anchorId)
          ? { ...node, tabs: [...node.tabs, tab] }
          : node;
      return { ...node, a: insert(node.a), b: insert(node.b) };
    }
    root = insert(root);
  }
  return root === layout.root ? layout : { ...layout, next, root };
}
function complete(layout: Layout) {
  const existing = new Set(tools(layout.root).map((t) => t.panel));
  return panelName.options.every((name) => existing.has(name));
}

function tools(node: Node) {
  return groups(node).flatMap((g) => g.tabs.filter((t) => t.kind === "panel"));
}
function withoutTools(node: Node): Node | undefined {
  if (node.kind === "group") {
    const tabs = node.tabs.filter((t) => t.kind !== "panel");
    if (!tabs.length && node.tabs.length) return;
    return {
      ...node,
      tabs,
      active: tabs.find((t) => t.id === node.active)?.id ?? tabs.find((t) => !t.hidden)?.id,
    };
  }
  const a = withoutTools(node.a),
    b = withoutTools(node.b);
  if (!a || !b) return a ?? b;
  return { ...node, a, b };
}

// Copy only panel positions across projects. Document references, chat owners,
// pin state and the internal split of each work area belong to its project.
export function workbench(local: Layout, source?: Layout): Layout {
  let next = local.next;
  const body = withoutTools(local.root);
  const center = body ?? { ...initialLayout().root, id: next++ };
  const make = (names: PanelName[]): Group => {
    const tabs: Tab[] = names.map((panel) => ({ kind: "panel", panel, id: String(next++) }));
    return { kind: "group", id: next++, tabs, active: tabs[0].id };
  };
  const split = (axis: Split["axis"], a: Node, b: Node, fixed: number): Split => ({
    kind: "split",
    axis,
    id: next++,
    a,
    b,
    ratio: 0.5,
    fixed,
  });
  const defaults = () =>
    split(
      "x",
      split("y", make(["projects", "devices"]), make(["files", "changes"]), dockSize.projects),
      split("x", center, make(["sessions", "usage"]), -dockSize.sessions),
      dockSize.left,
    );
  const usable = source && complete(source);
  let root: Node;
  if (!usable) root = defaults();
  else {
    const regions: Node[] = [];
    function count(n: Node) {
      if (!tools(n).length) {
        regions.push(n);
        return;
      }
      if (n.kind === "split") {
        count(n.a);
        count(n.b);
      } else if (n.tabs.some((t) => t.kind !== "panel")) regions.push(n);
    }
    count(source.root);
    const remaining = groups(center);
    const assigned = new Map<Node, Node>();
    if (regions.length === 1) assigned.set(regions[0], center);
    else
      for (const region of regions) {
        const hasChat = groups(region).some((g) => g.tabs.some((t) => t.kind === "chat"));
        const index = remaining.findIndex((g) => g.tabs.some((t) => t.kind === "chat") === hasChat);
        if (index >= 0) assigned.set(region, remaining.splice(index, 1)[0]);
      }
    function apply(n: Node): Node | undefined {
      const local = assigned.get(n);
      if (!tools(n).length) return local;
      if (n.kind === "split") {
        const a = apply(n.a),
          b = apply(n.b);
        return a && b ? { ...n, a, b, id: next++ } : (a ?? b);
      }
      const payload = local ? groups(local)[0] : undefined;
      const tabs: Tab[] = [];
      let inserted = false;
      let active: string | undefined;
      for (const t of n.tabs) {
        if (t.kind === "panel") {
          const id = String(next++);
          tabs.push({ ...t, id });
          if (t.id === n.active && !t.hidden) active = id;
        } else if (!inserted && payload) {
          tabs.push(...payload.tabs);
          inserted = true;
        }
      }
      const section: Group = {
        kind: "group",
        id: payload?.id ?? next++,
        tabs,
        active: active ?? payload?.active ?? tabs.find((t) => !t.hidden)?.id,
      };
      return local ? replaceGroup(local, section) : section;
    }
    root = apply(source.root) ?? defaults();
    if (regions.length !== 1)
      for (const pane of remaining) {
        if (pane.tabs.length)
          root = { kind: "split", axis: "x", a: root, b: pane, ratio: 0.57, id: next++ };
      }
  }
  const focus =
    groups(root).find((g) => g.id === local.focus)?.id ??
    groups(root).find((g) => selected(g)?.kind !== "panel")?.id ??
    groups(root)[0].id;
  return refocus({ root, focus, next, maximized: local.maximized });
}

function replaceGroup(node: Node, pane: Group): Node {
  if (node.kind === "group") return node.id === pane.id ? pane : node;
  return { ...node, a: replaceGroup(node.a, pane), b: replaceGroup(node.b, pane) };
}
export function prepare(layouts: Map<string, Layout>, scope: string, initial?: Content): Layout {
  const local = withNewPanels(layouts.get(scope) ?? initialLayout(initial));
  const recent = Array.from(layouts.values()).at(-1);
  if (complete(local)) return local;
  return workbench(local, recent && withNewPanels(recent));
}

// Project changes must not turn missing documents into panel moves. Only
// propagate actual navigation edits; a project with fewer panes is a projection.
function placement(node: Node): unknown {
  if (!tools(node).length) return null;
  if (node.kind === "split")
    return [node.axis, node.fixed ?? node.ratio, placement(node.a), placement(node.b)];
  return node.tabs
    .filter((t) => t.kind === "panel")
    .map((t) => [t.panel, t.pinned, t.hidden, t.id === node.active]);
}
export function syncPanels(
  cache: Map<string, Layout>,
  scope: string,
  previous: Layout,
  next: Layout,
) {
  if (
    previous.root === next.root ||
    JSON.stringify(placement(previous.root)) === JSON.stringify(placement(next.root))
  )
    return;
  for (const [name, layout] of cache) {
    if (name !== scope) cache.set(name, workbench(layout, next));
  }
}
