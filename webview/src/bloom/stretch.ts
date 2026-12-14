import { useEffect, type RefObject } from "react";

export function useEdgeStretch(ref: RefObject<HTMLElement | null>, session: string | undefined) {
  useEffect(() => {
    const root = ref.current;
    if (!session || !root) return;
    let box: HTMLElement | null = null;
    const pending = new Set<HTMLElement>();
    const scrollArea = (target: Element) => {
      let fallback: HTMLElement | null = null;
      for (
        let node = target.closest<HTMLElement>("*");
        node && node !== document.body;
        node = node.parentElement
      ) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(".messages,.task-list")) return node;
        if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) {
          if (node.scrollHeight > node.clientHeight + 1) return node;
          fallback ??= node;
        }
      }
      return fallback;
    };
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let finger: { x: number; y: number; last: number; pull: number } | undefined;
    const settle = () => {
      if (!box?.hasAttribute("data-pulling")) return;
      delete box.dataset.pulling;
      box.style.removeProperty("--stretch");
    };
    const release = () => {
      finger = undefined;
      settle();
    };
    function start(e: TouchEvent) {
      release();
      if (
        e.touches.length !== 1 ||
        motion?.matches ||
        !(e.target instanceof Element) ||
        e.target.closest("textarea,input,select,[contenteditable],.bloom-handle") ||
        window.getSelection()?.isCollapsed === false
      )
        return;
      box = scrollArea(e.target);
      if (
        !box ||
        (box.matches(".messages") && e.target.closest("a,button,pre,table,[role=button]"))
      )
        return;
      const { clientX: x, clientY: y } = e.touches[0];
      finger = { x, y, last: y, pull: 0 };
    }
    const move = (e: TouchEvent) => {
      if (!finger || !box) return;
      if (e.touches.length !== 1 || motion?.matches || window.getSelection()?.isCollapsed === false)
        return release();
      const { clientX: x, clientY: y } = e.touches[0];
      const dy = y - finger.last;
      finger.last = y;
      if (Math.abs(y - finger.y) < 6 && !finger.pull) return;
      if (Math.abs(x - finger.x) >= Math.abs(y - finger.y)) return release();
      const top = dy > 0 && box.scrollTop <= 0;
      const bottom = dy < 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
      if (!top && !bottom) {
        if (finger.pull) settle();
        finger.pull = 0;
        return;
      }
      finger.pull += Math.abs(dy);
      pending.add(box);
      box.dataset.pulling = "";
      box.dataset.edge = top ? "top" : "bottom";
      box.style.setProperty("--stretch", String(1 + 0.089 * (1 - Math.exp(-finger.pull / 118))));
    };
    const settled = (event: TransitionEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        pending.has(target) &&
        event.propertyName === "scale" &&
        !target.hasAttribute("data-pulling")
      ) {
        delete target.dataset.edge;
        pending.delete(target);
      }
    };
    document.addEventListener("transitionend", settled);
    document.addEventListener("touchstart", start, { passive: true, capture: true });
    document.addEventListener("touchmove", move, { passive: true, capture: true });
    document.addEventListener("touchend", release);
    document.addEventListener("touchcancel", release);
    window.addEventListener("blur", release);
    return () => {
      release();
      for (const target of pending) delete target.dataset.edge;
      document.removeEventListener("transitionend", settled);
      document.removeEventListener("touchstart", start, true);
      document.removeEventListener("touchmove", move, true);
      document.removeEventListener("touchend", release);
      document.removeEventListener("touchcancel", release);
      window.removeEventListener("blur", release);
    };
  }, [ref, session]);
}
