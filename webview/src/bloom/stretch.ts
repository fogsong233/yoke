import { useEffect, type RefObject } from "react";

const stretchLimit = 0.089;
const resistance = 118;

export function useEdgeStretch(ref: RefObject<HTMLElement | null>, session: string | undefined) {
  useEffect(() => {
    const root = ref.current;
    if (!session || !root) return;
    let box: HTMLElement | null = null;
    let frame = 0;
    let point: Touch | undefined;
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
      box.style.removeProperty("scale");
      box.style.removeProperty("clip-path");
    };
    const release = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      point = undefined;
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
    function paint() {
      frame = 0;
      if (!finger || !box || !point) return;
      const { clientX: x, clientY: y } = point;
      const dy = y - finger.last;
      if (Math.abs(y - finger.y) < 6 && !finger.pull) return;
      if (Math.abs(x - finger.x) >= Math.abs(y - finger.y)) return release();
      finger.last = y;
      const scrollTop = box.scrollTop;
      const top = dy > 0 && scrollTop <= 0;
      const bottom = dy < 0 && scrollTop + box.clientHeight >= box.scrollHeight - 1;
      if (!top && !bottom) {
        if (finger.pull) settle();
        finger.pull = 0;
        return;
      }
      const edge = top ? "top" : "bottom";
      if (!box.hasAttribute("data-pulling")) {
        if (box.dataset.edge === edge) {
          const scale = getComputedStyle(box).scale.split(" ").at(-1);
          const fraction = (Number(scale) - 1) / stretchLimit;
          if (fraction > 0 && fraction < 1) finger.pull = -resistance * Math.log1p(-fraction);
        }
        pending.add(box);
        box.dataset.pulling = "";
      }
      finger.pull += Math.abs(dy);
      if (box.dataset.edge !== edge) box.dataset.edge = edge;
      const scale = 1 + stretchLimit * (1 - Math.exp(-finger.pull / resistance));
      box.style.scale = `1 ${scale}`;
      if (!box.parentElement?.classList.contains("bloom-stretch")) {
        const cut = `${100 - 100 / scale}%`;
        box.style.clipPath = top ? `inset(0 0 ${cut})` : `inset(${cut} 0 0)`;
      }
    }
    const move = (e: TouchEvent) => {
      if (!finger) return;
      if (e.touches.length !== 1 || motion?.matches || window.getSelection()?.isCollapsed === false)
        return release();
      point = e.touches[0];
      if (!frame) frame = requestAnimationFrame(paint);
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
    document.addEventListener("transitioncancel", settled);
    document.addEventListener("touchstart", start, { passive: true, capture: true });
    document.addEventListener("touchmove", move, { passive: true, capture: true });
    document.addEventListener("touchend", release);
    document.addEventListener("touchcancel", release);
    window.addEventListener("blur", release);
    return () => {
      release();
      for (const target of pending) delete target.dataset.edge;
      document.removeEventListener("transitionend", settled);
      document.removeEventListener("transitioncancel", settled);
      document.removeEventListener("touchstart", start, true);
      document.removeEventListener("touchmove", move, true);
      document.removeEventListener("touchend", release);
      document.removeEventListener("touchcancel", release);
      window.removeEventListener("blur", release);
    };
  }, [ref, session]);
}
