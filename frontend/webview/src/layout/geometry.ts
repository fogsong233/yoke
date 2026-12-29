import { focused, type Group, type Layout, type Node, type Split } from "./model";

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

const gap = 6;

function minimum(node: Node, axis: Split["axis"]): number {
  if (node.kind === "group") return axis === "x" ? 280 : 204;
  const a = minimum(node.a, axis);
  const b = minimum(node.b, axis);
  return node.axis === axis ? a + gap + b : Math.max(a, b);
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
  function place(node: Node, box: Box) {
    if (node.kind === "group") {
      panes.push({ pane: node, box });
      return;
    }
    const dimension = node.axis === "x" ? "width" : "height";
    const offset = node.axis === "x" ? "left" : "top";
    const length = box[dimension] - gap;
    const min = minimum(node.a, node.axis);
    const max = length - minimum(node.b, node.axis);
    const ratio = preview?.id === node.id ? preview.ratio : node.ratio;
    const value = Math.min(max, Math.max(min, Math.round(length * ratio)));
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
