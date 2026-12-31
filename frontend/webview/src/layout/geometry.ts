import {
  dockSize,
  selected,
  focused,
  visible,
  isNavigation,
  type Group,
  type Layout,
  type Node,
  type Split,
} from "./model";

export type Size = { width: number; height: number };
export type Box = Size & { left: number; top: number };
export type Divider = {
  split: Split;
  box: Box;
  length: number;
  min: number;
  max: number;
  value: number;
};
type Placement = { pane: Group; box: Box };

const gap = 5;

function minimum(node: Node, axis: Split["axis"]): number {
  if (!visible(node)) return 0;
  if (node.kind === "group")
    return isNavigation(node) ? (axis === "x" ? 164 : 94) : axis === "x" ? 280 : 204;
  const a = minimum(node.a, axis);
  const b = minimum(node.b, axis);
  return node.axis === axis ? a + (a && b ? gap : 0) + b : Math.max(a, b);
}

export function fits(root: Node, { width, height }: Size) {
  return minimum(root, "x") <= width && minimum(root, "y") <= height;
}

export function arrange(
  layout: Layout,
  size: Size,
  narrow: boolean,
  preview?: { id: number; ratio: number },
) {
  const panes: Placement[] = [];
  const dividers: Divider[] = [];
  function place(node: Node, box: Box): void {
    if (node.kind === "group") {
      panes.push({ pane: node, box });
      return;
    }
    if (!visible(node.a)) return place(node.b, box);
    if (!visible(node.b)) return place(node.a, box);
    const dimension = node.axis === "x" ? "width" : "height";
    const offset = node.axis === "x" ? "left" : "top";
    const length = box[dimension] - gap;
    const min = minimum(node.a, node.axis);
    const max = length - minimum(node.b, node.axis);
    const ratio = preview?.id === node.id ? preview.ratio : node.ratio;
    // Give a selected monitor room in the stock dock. Explicit resizing takes precedence.
    const initialDock = node.ratio === 0.5 && preview?.id !== node.id;
    const device =
      initialDock &&
      node.axis === "y" &&
      node.fixed === dockSize.projects &&
      node.a.kind === "group"
        ? selected(node.a)
        : undefined;
    const usage =
      initialDock &&
      node.axis === "x" &&
      node.fixed === -dockSize.sessions &&
      node.b.kind === "group"
        ? selected(node.b)
        : undefined;
    const pixels =
      device?.kind === "panel" && device.panel === "devices"
        ? Math.min(dockSize.devices, Math.round(length * 0.5))
        : usage?.kind === "panel" && usage.panel === "usage"
          ? length - dockSize.usage
          : node.fixed && preview?.id !== node.id
            ? node.fixed + (node.fixed < 0 ? length : 0)
            : length * ratio;
    const value = Math.min(max, Math.max(min, Math.round(pixels)));
    const start = box[offset] + value;
    place(node.a, { ...box, [dimension]: value });
    dividers.push({
      split: node,
      box: { ...box, [offset]: start, [dimension]: gap },
      min,
      max,
      value,
      length,
    });
    place(node.b, { ...box, [dimension]: length - value, [offset]: start + gap });
  }
  // Flat keyed siblings keep unrelated panels mounted when an ancestor splits or joins.
  const compact = narrow || !fits(layout.root, size);
  place(compact || layout.maximized ? focused(layout) : layout.root, { ...size, left: 0, top: 0 });
  return { compact, panes, dividers };
}
