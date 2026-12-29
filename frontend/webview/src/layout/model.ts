import { matches, type Content, type Tab } from "./content";

export type Group = { kind: "group"; id: number; tabs: Tab[]; active?: string };
export type Split = { kind: "split"; id: number; axis: "x" | "y"; ratio: number; a: Node; b: Node };
export type Node = Group | Split;
export type Layout = { root: Node; focus: number; maximized: boolean; next: number };
export type Edge = "left" | "right" | "top" | "bottom";
export type Destination = { group: number; edge?: Edge; before?: string };
export type CloseAction = "tab" | "others" | "left" | "right" | "all";

function group(id: number, tabs: Tab[] = [], active = tabs[0]?.id): Group {
  return { kind: "group", id, tabs, active };
}

export function initialLayout(content?: Content): Layout {
  const root = group(0, content ? [{ ...content, id: "1" }] : []);
  return { root, focus: root.id, maximized: false, next: 2 };
}

export function groups(root: Node): Group[] {
  return root.kind === "group" ? [root] : [...groups(root.a), ...groups(root.b)];
}

export function selected(pane: Group) {
  return pane.tabs.find((tab) => tab.id === pane.active);
}

export function focused(layout: Layout) {
  return groups(layout.root).find((pane) => pane.id === layout.focus)!;
}

function sibling(node: Node, id: number): Node | undefined {
  if (node.kind === "group") return;
  if (node.a.id === id) return node.b;
  if (node.b.id === id) return node.a;
  return sibling(node.a, id) ?? sibling(node.b, id);
}

function edit(node: Node, id: number, next: Node | null): Node | null {
  if (node.id === id) return next;
  if (node.kind === "group") return node;
  const a = edit(node.a, id, next);
  const b = edit(node.b, id, next);
  if (!a || !b) return a ?? b;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function update(layout: Layout, pane: Group, focus = layout.focus): Layout {
  if (focused(layout) === pane && layout.focus === focus) return layout;
  return { ...layout, root: edit(layout.root, pane.id, pane)!, focus };
}

export function select(layout: Layout, pane: Group, id = pane.active): Layout {
  return update(layout, pane.active === id ? pane : { ...pane, active: id }, pane.id);
}

export function resize(layout: Layout, split: Split, ratio: number): Layout {
  return { ...layout, root: edit(layout.root, split.id, { ...split, ratio })! };
}

export function pin(layout: Layout, id: string): Layout {
  const pane = groups(layout.root).find((p) => p.tabs.some((tab) => tab.id === id));
  if (!pane) return layout;
  const tabs = pane.tabs.map((tab) => (tab.id === id ? { ...tab, pinned: !tab.pinned } : tab));
  tabs.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return update(layout, { ...pane, tabs });
}

function remove(layout: Layout, pane: Group, removed: Tab[]): Layout {
  const tabs = pane.tabs.filter((tab) => !removed.includes(tab));
  if (!tabs.length && layout.root.kind === "split") {
    const root = edit(layout.root, pane.id, null)!;
    const focus =
      pane.id === layout.focus ? groups(sibling(layout.root, pane.id)!)[0].id : layout.focus;
    return { ...layout, root, focus, maximized: layout.maximized && root.kind === "split" };
  }
  const active = pane.tabs.findIndex((tab) => tab.id === pane.active);
  const retained = pane.tabs.slice(active).find((tab) => tabs.includes(tab)) ?? tabs.at(-1);
  return update(layout, group(pane.id, tabs, retained?.id));
}

export function close(layout: Layout, action: CloseAction, id = focused(layout).active) {
  const pane = groups(layout.root).find((p) => p.tabs.some((tab) => tab.id === id));
  if (!pane) return { layout, removed: [] };
  const index = pane.tabs.findIndex((tab) => tab.id === id);
  const removed = pane.tabs.filter((tab, i) => {
    if (action === "tab") return i === index;
    if (tab.pinned) return false;
    switch (action) {
      case "others":
        return i !== index;
      case "left":
        return i < index;
      case "right":
        return i > index;
      case "all":
        return true;
    }
  });
  return { layout: removed.length ? remove(layout, pane, removed) : layout, removed };
}

export function move(layout: Layout, content: Content, dest: Destination): Layout {
  const panes = groups(layout.root);
  const target = panes.find((p) => p.id === dest.group);
  if (!target) return layout;
  const from = panes.find((p) => p.tabs.some((tab) => matches(tab, content)));
  const existing = from?.tabs.find((tab) => matches(tab, content));
  let next = layout.next;
  const tab: Tab = { ...content, id: existing?.id ?? String(next++), pinned: existing?.pinned };
  if (dest.before === tab.id) return layout;
  const draft = existing && from && from !== target ? remove(layout, from, [existing]) : layout;
  if (!dest.edge) {
    const tabs = target.tabs.filter((item) => item !== existing);
    const index = tabs.findIndex((item) => item.id === dest.before);
    tabs.splice(index < 0 ? tabs.length : index, 0, tab);
    return update({ ...draft, next }, group(target.id, tabs, tab.id), target.id);
  }

  const alone = from === target && target.tabs.length === 1;
  const other = group(next++, alone ? [] : [tab]);
  const rest =
    from === target && !alone && existing
      ? groups(remove(layout, target, [existing]).root).find((p) => p.id === target.id)!
      : target;
  const start = dest.edge === "left" || dest.edge === "top";
  const split: Split = {
    kind: "split",
    id: next++,
    axis: dest.edge === "left" || dest.edge === "right" ? "x" : "y",
    ratio: 0.5,
    a: start ? other : rest,
    b: start ? rest : other,
  };
  return { root: edit(draft.root, target.id, split)!, next, focus: other.id, maximized: false };
}

export function open(layout: Layout, content: Content): Layout {
  const panes = groups(layout.root);
  const current = focused(layout);
  const existing = panes.find((p) => p.tabs.some((tab) => matches(tab, content)));
  if (existing) {
    const tab = existing.tabs.find((t) => matches(t, content))!;
    const tabs = existing.tabs.map((t) =>
      t === tab ? { ...content, id: t.id, pinned: t.pinned } : t,
    );
    return update(layout, group(existing.id, tabs, tab.id), existing.id);
  }
  const chat = content.kind === "chat";
  const accepts = (pane: Group) =>
    !pane.tabs.length || pane.tabs.some((tab) => (tab.kind === "chat") === chat);
  const target = accepts(current) ? current : panes.find(accepts);
  if (!target && layout.root.kind === "group") {
    const split = move(layout, content, { group: current.id, edge: chat ? "right" : "left" });
    return split.root.kind === "split" ? resize(split, split.root, 0.63) : split;
  }
  return move(layout, content, { group: (target ?? current).id });
}

export function openBeside(layout: Layout, chat: Content, content: Content): Layout {
  const both = open(open(layout, chat), content);
  const target = focused(both);
  return target.tabs.some((tab) => matches(tab, chat))
    ? move(both, content, { group: target.id, edge: "left" })
    : { ...both, maximized: false };
}

export function merge(layout: Layout, pane: Group, all = false): Layout {
  const other = sibling(layout.root, pane.id);
  if (!other) return layout;
  const target = groups(other)[0];
  const tabs = all ? groups(layout.root).flatMap((p) => p.tabs) : [...target.tabs, ...pane.tabs];
  const combined = group(target.id, tabs, pane.active ?? target.active);
  const root = all ? combined : edit(edit(layout.root, pane.id, null)!, target.id, combined)!;
  return { ...layout, root, focus: target.id, maximized: false };
}
