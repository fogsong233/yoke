import { matches, type Content, type Tab } from "./content";

export const dockSize = {
  left: 222,
  projects: 144,
  sessions: 240,
  usage: 316,
  devices: 408,
} as const;

export type Group = { kind: "group"; id: number; tabs: Tab[]; active?: string };
export type Split = {
  kind: "split";
  id: number;
  axis: "x" | "y";
  ratio: number;
  fixed?: number;
  a: Node;
  b: Node;
};
export type Node = Group | Split;
export type Layout = {
  root: Node;
  focus: number;
  maximized: boolean;
  next: number;
  returnFocus?: number;
};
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

export function visible(node: Node): boolean {
  return node.kind === "split"
    ? visible(node.a) || visible(node.b)
    : !node.tabs.length || node.tabs.some((t) => !t.hidden);
}
export function visibleGroups(node: Node) {
  return groups(node).filter(visible);
}
export function isNavigation(pane: Group) {
  return pane.tabs.length > 0 && pane.tabs.every((t) => t.hidden || t.kind === "panel");
}
export function selected(pane: Group) {
  return pane.tabs.find((tab) => !tab.hidden && tab.id === pane.active);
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

export function edit(node: Node, id: number, next: Node | null): Node | null {
  if (node.id === id) return next;
  if (node.kind === "group") return node;
  const a = edit(node.a, id, next);
  const b = edit(node.b, id, next);
  if (!a || !b) return a ?? b;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function returnFocusFor(previous: Layout, root: Node, focus: number): number | undefined {
  const target = groups(root).find((pane) => pane.id === focus);
  if (!target || !isNavigation(target)) return undefined;
  const prior = focused(previous);
  const candidate = prior && !isNavigation(prior) ? prior.id : previous.returnFocus;
  return candidate !== undefined &&
    groups(root).some((pane) => pane.id === candidate && visible(pane) && !isNavigation(pane))
    ? candidate
    : undefined;
}

function update(layout: Layout, pane: Group, focus = layout.focus): Layout {
  if (focused(layout) === pane && layout.focus === focus) return layout;
  const root = edit(layout.root, pane.id, pane)!;
  return { ...layout, root, focus, returnFocus: returnFocusFor(layout, root, focus) };
}

export function select(layout: Layout, pane: Group, id = pane.active): Layout {
  return update(layout, pane.active === id ? pane : { ...pane, active: id }, pane.id);
}

export function resize(layout: Layout, split: Split, ratio: number, length?: number): Layout {
  const fixed =
    split.fixed && length ? Math.round((split.fixed < 0 ? ratio - 1 : ratio) * length) : undefined;
  return { ...layout, root: edit(layout.root, split.id, { ...split, ratio, fixed })! };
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
    return {
      ...layout,
      root,
      focus,
      maximized: layout.maximized && root.kind === "split",
      returnFocus: returnFocusFor(layout, root, focus),
    };
  }
  const active = pane.tabs.findIndex((tab) => tab.id === pane.active);
  const retained =
    pane.tabs.slice(active).find((tab) => !tab.hidden && tabs.includes(tab)) ??
    tabs.filter((t) => !t.hidden).at(-1);
  return update(layout, group(pane.id, tabs, retained?.id));
}

export function close(layout: Layout, action: CloseAction, id = focused(layout).active) {
  const pane = groups(layout.root).find((p) => p.tabs.some((tab) => tab.id === id));
  if (!pane) return { layout, removed: [] };
  const index = pane.tabs.findIndex((tab) => tab.id === id);
  const removed = pane.tabs.filter((tab, i) => {
    if (tab.hidden) return false;
    if (action === "tab") return i === index;
    if (tab.kind === "panel") return false;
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
  if (!removed.length) return { layout, removed };
  const parked = removed.filter(
    (t) =>
      t.kind === "panel" ||
      (t.kind === "chat" &&
        groups(layout.root).some((g) => g.tabs.some((x) => x.kind === "panel")) &&
        !groups(layout.root).some((g) =>
          g.tabs.some((x) => x.kind === "chat" && !removed.includes(x)),
        )),
  );
  if (!parked.length) {
    const next = remove(layout, pane, removed);
    if (!visible(next.root)) {
      const root = edit(layout.root, pane.id, group(pane.id))!;
      return { layout: { ...layout, root, focus: pane.id, maximized: false }, removed };
    }
    return { layout: refocus(next), removed };
  }
  const tabs = pane.tabs
    .filter((t) => !removed.includes(t) || parked.includes(t))
    .map((t) => (parked.includes(t) ? { ...t, hidden: true } : t));
  const active = tabs.find((t) => !t.hidden && t.id === pane.active) ?? tabs.find((t) => !t.hidden);
  const next = update(layout, group(pane.id, tabs, active?.id));
  if (!visible(next.root)) return { layout, removed: [] };
  return { layout: refocus(next), removed };
}

export function refocus(layout: Layout): Layout {
  const panes = visibleGroups(layout.root);
  if (!panes.length || panes.some((p) => p.id === layout.focus)) return layout;
  const focus = (panes.find((p) => !isNavigation(p)) ?? panes[0]).id;
  return {
    ...layout,
    focus,
    maximized: false,
    returnFocus: returnFocusFor(layout, layout.root, focus),
  };
}

export function restoreContentFocus(layout: Layout): Layout {
  const current = focused(layout);
  if (!current || !isNavigation(current) || layout.returnFocus === undefined) return layout;
  const target = groups(layout.root).find(
    (pane) => pane.id === layout.returnFocus && visible(pane) && !isNavigation(pane),
  );
  if (!target) return { ...layout, returnFocus: undefined };
  return { ...layout, focus: target.id, returnFocus: undefined };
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

  const alone = from === target && target.tabs.filter((t) => !t.hidden).length === 1;
  if (alone && content.kind === "panel") return layout;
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
    fixed:
      content.kind === "panel"
        ? (start ? 1 : -1) * (dest.edge === "left" || dest.edge === "right" ? 224 : 172)
        : undefined,
    a: start ? other : rest,
    b: start ? rest : other,
  };
  const root = edit(draft.root, target.id, split)!;
  return {
    root,
    next,
    focus: other.id,
    maximized: false,
    returnFocus: returnFocusFor(layout, root, other.id),
  };
}

export function insertBetween(layout: Layout, content: Content, divider: Split): Layout {
  const source = groups(layout.root).find((p) => p.tabs.some((t) => matches(t, content)));
  const existing = source?.tabs.find((t) => matches(t, content));
  let next = layout.next;
  const tab: Tab = { ...content, id: existing?.id ?? String(next++), pinned: existing?.pinned };
  const addition = group(next++, [tab]);
  const offset = divider.fixed && divider.fixed < 0;
  const split: Split = {
    kind: "split",
    id: next++,
    axis: divider.axis,
    ratio: 0.5,
    fixed:
      content.kind === "panel" ? (offset ? -1 : 1) * (divider.axis === "x" ? 224 : 172) : undefined,
    a: offset ? divider.a : addition,
    b: offset ? addition : divider.b,
  };
  const replacement = offset ? { ...divider, a: split } : { ...divider, b: split };
  const root = edit(layout.root, divider.id, replacement)!;
  const result = {
    ...layout,
    next,
    root,
    focus: addition.id,
    maximized: false,
    returnFocus: returnFocusFor(layout, root, addition.id),
  };
  return source && existing ? remove(result, source, [existing]) : result;
}

export function open(layout: Layout, content: Content): Layout {
  const panes = groups(layout.root);
  const current = focused(layout);
  const useChat =
    content.kind === "chat" && panes.some((p) => p.tabs.some((t) => t.kind === "panel"));
  const exact = panes.find((p) => p.tabs.some((t) => matches(t, content)));
  const replace = useChat
    ? [current, ...panes].find((p) => p.tabs.some((t) => t.kind === "chat" && !t.pinned))
    : undefined;
  const existing = exact ?? replace;
  if (existing) {
    const tab = existing.tabs.find((t) =>
      exact ? matches(t, content) : t.kind === "chat" && !t.pinned,
    )!;
    const reopened = {
      ...content,
      id: tab.id,
      pinned: tab.pinned,
      ...(content.kind === "screen" && { screenActivation: (tab.screenActivation ?? 0) + 1 }),
    };
    const tabs = existing.tabs.map((t) => (t === tab ? reopened : t));
    return update(layout, group(existing.id, tabs, tab.id), existing.id);
  }
  const chat = content.kind === "chat";
  const accepts = (pane: Group) =>
    !pane.tabs.length ||
    pane.tabs.some((tab) => tab.kind !== "panel" && (tab.kind === "chat") === chat);
  const target = accepts(current) ? current : panes.find(accepts);
  if (!target && panes.some((p) => p.tabs.some((t) => t.kind === "panel"))) {
    const peer = panes.find((p) => p.tabs.some((t) => t.kind !== "panel")) ?? current;
    const next = move(layout, content, { group: peer.id, edge: chat ? "right" : "left" });
    return { ...next, maximized: layout.maximized };
  }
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
  const combined = group(
    target.id,
    tabs,
    selected(pane)?.id ?? selected(target)?.id ?? tabs.find((t) => !t.hidden)?.id,
  );
  const root = all ? combined : edit(edit(layout.root, pane.id, null)!, target.id, combined)!;
  return {
    ...layout,
    root,
    focus: target.id,
    maximized: false,
    returnFocus: returnFocusFor(layout, root, target.id),
  };
}
