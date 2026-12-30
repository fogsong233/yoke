import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Content } from "./content";
import { fits, type arrange, type Box, type Size } from "./geometry";
import { groups, insertBetween, move, type Destination, type Layout } from "./model";

export type Marker = Box & { insert?: boolean };

export function drop(
  event: PointerEvent,
  root: HTMLElement,
  layout: Layout,
  size: Size,
  frame: ReturnType<typeof arrange>,
  content: Content,
): { marker: Marker; layout: Layout } | undefined {
  const origin = root.getBoundingClientRect();
  const left = event.clientX - origin.left;
  const top = event.clientY - origin.top;
  const placement = frame.panes.find(
    ({ box }) =>
      left >= box.left &&
      left < box.left + box.width &&
      top >= box.top &&
      top < box.top + box.height,
  );
  if (!placement) {
    const divider = frame.dividers.find(
      ({ box }) =>
        left >= box.left &&
        left < box.left + box.width &&
        top >= box.top &&
        top < box.top + box.height,
    );
    if (!divider) return;
    const next = insertBetween(layout, content, divider.split);
    if (!fits(next.root, size)) return;
    return { layout: next, marker: { ...divider.box, insert: true } };
  }
  const { pane, box } = placement;
  const at = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target;
  const tab = at instanceof Element ? at.closest<HTMLElement>(".canvas-tab") : null;
  const bar = at instanceof Element && at.closest(".canvas-bar");
  const dest: Destination = { group: pane.id };
  let marker: Marker = { ...box };
  if (tab?.dataset.tab) {
    const rect = tab.getBoundingClientRect();
    const group = groups(layout.root).find((p) => p.tabs.some((t) => t.id === tab.dataset.tab));
    if (!group) return;
    dest.group = group.id;
    dest.before = tab.dataset.tab;
    marker = {
      left: rect.left - origin.left,
      top: rect.top - origin.top,
      width: 3,
      height: rect.height,
      insert: true,
    };
  } else if (!frame.compact && !bar) {
    const x = (left - box.left) / box.width;
    const y = (top - box.top) / box.height;
    if (x < 0.23 || x > 0.77) {
      dest.edge = x < 0.5 ? "left" : "right";
      marker.width /= 2;
      if (x > 0.5) marker.left += marker.width;
    } else if (y < 0.25 || y > 0.75) {
      dest.edge = y < 0.5 ? "top" : "bottom";
      marker.height /= 2;
      if (y > 0.5) marker.top += marker.height;
    }
  }
  const next = move(layout, content, dest);
  if (next === layout || (dest.edge && !fits(next.root, size))) return;
  return { layout: next, marker };
}

export function usePointerTrack(scope: string, layout?: Layout) {
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), [scope, layout]);

  return (
    event: ReactPointerEvent,
    preview: (event: PointerEvent) => void,
    finish: (apply: boolean) => void,
  ) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    cancel.current?.();
    const { clientX, clientY, pointerId, currentTarget } = event;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let active = false;
    function end(apply: boolean) {
      controller.abort();
      cancel.current = null;
      if (!active) return;
      if (currentTarget.hasPointerCapture?.(pointerId))
        currentTarget.releasePointerCapture(pointerId);
      finish(apply);
      const suppress = (click: Event) => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      currentTarget.addEventListener("click", suppress, { capture: true, once: true });
      window.setTimeout(() => currentTarget.removeEventListener("click", suppress, true), 0);
    }
    cancel.current = () => end(false);
    window.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== pointerId) return;
        if (!active) {
          if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5) return;
          if (!currentTarget.isConnected) return end(false);
          active = true;
          currentTarget.setPointerCapture?.(pointerId);
        }
        preview(e);
      },
      options,
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== pointerId) return;
        if (active) preview(e);
        end(true);
      },
      options,
    );
    window.addEventListener(
      "pointercancel",
      (e) => {
        if (e.pointerId === pointerId) end(false);
      },
      options,
    );
    window.addEventListener("blur", () => end(false), { signal: controller.signal });
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        end(false);
      },
      options,
    );
  };
}
