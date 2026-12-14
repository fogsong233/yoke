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
  warmSent?: () => void,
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
          target: Element;
          surface: HTMLElement;
          active: boolean;
        }
      | undefined;
    let suppressUntil = 0;
    let frame = 0;
    const selected = () => window.getSelection()?.isCollapsed === false;
    function paint() {
      frame = 0;
      const d = drag;
      if (!d?.active) return;
      if (d.sent) {
        if (!d.closing)
          d.surface.style.setProperty("--sent-phase", String(phase(d.distance, d.width)));
        const reach = d.width * (d.closing ? 0.48 : 0.18);
        const pull = reach * (1 - Math.exp(-d.distance / reach));
        d.surface.style.setProperty("--sent-x", pull + "px");
        d.surface.style.setProperty("--sent-fade", String(1 - (0.45 * pull) / reach));
      } else {
        const travel = d.closing ? d.width - d.distance : d.distance;
        drawer!.style.transform = `translateX(${travel - d.width}px)`;
        scrim?.style.setProperty("opacity", String(travel / d.width));
      }
    }
    const scrim = root.querySelector<HTMLElement>(".bloom-drawer-scrim");
    const cancel = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        paint();
      }
      if (drag?.active) {
        // A flick can deliver the last move and release before the same paint.
        // Commit the finger position as the starting point of the transition.
        (drag.sent ? drag.surface : drawer).getBoundingClientRect();
        root.removeAttribute("data-sent-drag");
        drag.surface.style.removeProperty("--sent-x");
        drag.surface.style.removeProperty("--sent-fade");
        drag.surface.style.removeProperty("--sent-phase");
        root.removeAttribute("data-dragging");
        drawer.style.removeProperty("transform");
        scrim?.style.removeProperty("opacity");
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
      const sentView = !closing && setSentOpen && root.querySelector<HTMLElement>(".sent-view");
      const returning = !!sentView;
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
        width: 0,
        closing: closing || returning,
        sent: returning,
        zone,
        target: e.target,
        surface: sentView || zone,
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
      if (!d.active && !d.closing) d.sent = delta < 0 && !!setSentOpen;
      const dx = delta * (d.closing !== d.sent ? -1 : 1);
      const dy = Math.abs(e.touches[0].clientY - d.y);
      const starting = !d.active;
      if (!d.active) {
        if (e.timeStamp - d.time > 330 || dx < -6 || (dy > 7 && dy > dx)) return cancel();
        if (dx < 10 || dx < dy * 1.45) return;
        for (let el: Element | null = d.target; el && el !== d.zone; el = el.parentElement) {
          if (
            /auto|scroll/.test(getComputedStyle(el).overflowX) &&
            el.scrollWidth > el.clientWidth + 1
          )
            return cancel();
        }
        d.width = (d.sent ? d.zone.clientWidth : drawer.offsetWidth) || innerWidth;
        d.active = true;
        if (d.sent) {
          root.dataset.sentDrag = d.closing ? "back" : "open";
          if (!d.closing) warmSent?.();
        } else root.dataset.dragging = "";
      }
      e.preventDefault();
      d.speed = (dx - d.last) / Math.max(1, e.timeStamp - d.at);
      d.at = e.timeStamp;
      d.last = dx;
      if (d.sent) {
        d.tip = e.touches[0].clientY;
        d.distance = Math.max(0, dx);
      } else {
        // Ease the last quarter so even a full-width swipe has room to settle.
        const edge = d.width * 0.75;
        const overshoot = Math.max(0, dx - edge);
        d.distance = overshoot
          ? edge + overshoot / (1 + overshoot / (d.width - edge))
          : Math.max(0, dx);
      }
      if (starting) paint();
      else if (!frame) frame = requestAnimationFrame(paint);
    };
    function end(e: TouchEvent) {
      const d = drag;
      if (d?.active && !e.touches.length && !selected() && !document.querySelector(blocked)) {
        if (frame) {
          cancelAnimationFrame(frame);
          paint();
        }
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
  }, [app, enabled, setOpen, setSentOpen, warmSent]);
}
