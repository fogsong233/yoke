import { useEffect, type RefObject } from "react";

const phase = (distance: number, width: number) => Math.min(1, distance / (width * 0.24));
const interactive =
  "a,button,input,select,textarea,summary,label,video,audio,img,[contenteditable],[role=button],[role=link],pre,code,table,.code-block,.table-scroll,.diff-view,.code-view";
const blocked = ".dialog-overlay,.agent-popover-layer,.board-page,.side-panel,[aria-modal=true]";

export type SentPull = { y: number; phase: number };

export function useDrawerSwipe(
  app: RefObject<HTMLElement | null>,
  enabled: boolean,
  setOpen: (open: boolean) => void,
  setSentOpen?: (open: boolean, pull?: SentPull) => void,
) {
  useEffect(() => {
    const root = app.current;
    const drawer = root?.querySelector<HTMLElement>(".sidebar");
    if (!enabled || !root || !drawer) return;
    let drag:
      | {
          id: number;
          x: number;
          y: number;
          time: number;
          last: number;
          at: number;
          speed: number;
          tip: number;
          distance: number;
          width: number;
          closing: boolean;
          sent: boolean;
          zone: HTMLElement;
          active: boolean;
        }
      | undefined;
    let suppressUntil = 0;
    const selected = () => window.getSelection()?.isCollapsed === false;
    const cancel = () => {
      if (drag?.active) {
        // A flick can deliver the last move and release before the same paint.
        // Commit the finger position as the starting point of the transition.
        (drag.sent ? drag.zone : drawer).getBoundingClientRect();
        root.removeAttribute("data-sent-drag");
        root.style.removeProperty("--sent-x");
        root.style.removeProperty("--sent-fade");
        root.style.removeProperty("--sent-phase");
        root.removeAttribute("data-dragging");
        root.style.removeProperty("--drawer-x");
        root.style.removeProperty("--drawer-opacity");
        suppressUntil = performance.now() + 280;
      }
      drag = undefined;
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length === 1) suppressUntil = 0;
      cancel();
      if (
        e.touches.length !== 1 ||
        !(e.target instanceof Element) ||
        selected() ||
        document.querySelector(blocked)
      )
        return;
      const t = e.touches[0];
      if (t.clientX < 24 || t.clientX > innerWidth - 24) return;
      const closing = drawer.classList.contains("sidebar-open");
      const returning = !closing && !!setSentOpen && !!root.querySelector(".sent-view");
      const control = e.target.closest(interactive);
      if (
        control &&
        !(returning && control.matches(".sent-card")) &&
        !(closing && control.matches(".task-item"))
      )
        return;
      const zone = e.target.closest<HTMLElement>(
        closing ? ".sidebar" : returning ? ".sent-list" : ".messages",
      );
      if (!zone || !root.contains(zone)) return;
      for (let el: Element | null = e.target; el && el !== zone; el = el.parentElement) {
        if (
          el.scrollWidth > el.clientWidth + 1 &&
          /auto|scroll/.test(getComputedStyle(el).overflowX)
        )
          return;
      }
      drag = {
        id: t.identifier,
        x: t.clientX,
        y: t.clientY,
        time: e.timeStamp,
        last: 0,
        at: e.timeStamp,
        speed: 0,
        tip: t.clientY,
        distance: 0,
        width: returning ? zone.clientWidth || innerWidth : drawer.offsetWidth,
        closing: closing || returning,
        sent: returning,
        zone,
        active: false,
      };
    };
    const move = (e: TouchEvent) => {
      const d = drag;
      if (!d) return;
      if (
        e.touches.length !== 1 ||
        e.touches[0].identifier !== d.id ||
        !e.cancelable ||
        selected() ||
        document.querySelector(blocked)
      )
        return cancel();
      const delta = e.touches[0].clientX - d.x;
      if (!d.active && !d.closing && delta < -6 && setSentOpen) {
        d.sent = true;
        d.width = d.zone.clientWidth || innerWidth;
      }
      const dx = delta * (d.closing !== d.sent ? -1 : 1);
      const dy = Math.abs(e.touches[0].clientY - d.y);
      if (!d.active) {
        if (e.timeStamp - d.time > 330 || dx < -6 || (dy > 7 && dy > dx)) return cancel();
        if (dx < 10) return;
        if (dx < dy * 1.45) return cancel();
        d.active = true;
        if (d.sent) root.dataset.sentDrag = d.closing ? "back" : "open";
        else root.dataset.dragging = "";
      }
      e.preventDefault();
      d.speed = (dx - d.last) / Math.max(1, e.timeStamp - d.at);
      d.at = e.timeStamp;
      d.last = dx;
      if (d.sent) {
        d.tip = e.touches[0].clientY;
        d.distance = Math.max(0, dx);
        if (!d.closing) root.style.setProperty("--sent-phase", String(phase(d.distance, d.width)));
        const reach = d.width * (d.closing ? 0.48 : 0.18);
        const pull = reach * (1 - Math.exp(-d.distance / reach));
        root.style.setProperty("--sent-x", pull + "px");
        root.style.setProperty("--sent-fade", String(1 - (0.45 * pull) / reach));
        return;
      }
      // Ease the last quarter so even a full-width swipe has room to settle.
      const edge = d.width * 0.75;
      const overshoot = Math.max(0, dx - edge);
      d.distance = overshoot
        ? edge + overshoot / (1 + overshoot / (d.width - edge))
        : Math.max(0, dx);
      const travel = d.closing ? d.width - d.distance : d.distance;
      root.style.setProperty("--drawer-x", `${travel - d.width}px`);
      root.style.setProperty("--drawer-opacity", String(travel / d.width));
    };
    function end(e: TouchEvent) {
      const d = drag;
      if (d?.active && !e.touches.length && !selected() && !document.querySelector(blocked)) {
        if (e.cancelable) e.preventDefault();
        const v = e.timeStamp - d.at < 100 ? d.speed : 0;
        if (d.sent) {
          if ((d.distance > d.width * 0.24 && v > -0.4) || (v > 0.58 && d.distance > 32))
            setSentOpen?.(!d.closing, { y: d.tip, phase: phase(d.distance, d.width) });
        } else if ((d.distance > d.width * 0.38 && v > -0.45) || (v > 0.6 && d.distance > 32))
          setOpen(!d.closing);
      }
      cancel();
    }
    const click = (e: MouseEvent) => {
      if (e.detail && performance.now() < suppressUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    document.addEventListener("touchstart", start, { passive: true, capture: true });
    root.addEventListener("touchmove", move, { passive: false });
    root.addEventListener("touchend", end, { passive: false });
    root.addEventListener("touchcancel", cancel);
    root.addEventListener("click", click, true);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      document.removeEventListener("touchstart", start, true);
      root.removeEventListener("touchmove", move);
      root.removeEventListener("touchend", end);
      root.removeEventListener("touchcancel", cancel);
      root.removeEventListener("click", click, true);
      window.removeEventListener("blur", cancel);
    };
  }, [app, enabled, setOpen, setSentOpen]);
}
