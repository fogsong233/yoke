import { useEffect, type RefObject } from "react";

const phase = (distance: number, width: number) => Math.min(1, distance / (width * 0.24));
const interactive =
  "a,button,input,select,textarea,summary,label,video,audio,img,[contenteditable],[role=button],[role=link],pre,code,table,.code-block,.table-scroll,.diff-view,.code-view";
const blocked = ".dialog-overlay,.agent-popover-layer,.board-page,.side-panel,[aria-modal=true]";

export type SentPull = { y: number; phase: number; anchor?: string };

function committed(distance: number, width: number, speed: number) {
  return (distance > width * 0.24 && speed > -0.4) || (speed > 0.58 && distance > 32);
}

function paintPull(surface: HTMLElement, width: number, distance: number, closing: boolean) {
  if (!closing) surface.style.setProperty("--sent-phase", String(phase(distance, width)));
  const reach = width * (closing ? 0.48 : 0.18);
  const pull = reach * (1 - Math.exp(-distance / reach));
  surface.style.setProperty("--sent-x", pull + "px");
  surface.style.setProperty("--sent-fade", String(1 - (0.45 * pull) / reach));
}

function bindDesktopDrag(
  root: HTMLElement,
  open: (open: boolean, pull?: SentPull) => void,
  warm?: () => void,
) {
  const abort = new AbortController();
  const options = { capture: true, signal: abort.signal };
  const overlay =
    ".dialog-overlay,.agent-popover-layer,.board-page,.side-panel.maximized,[aria-modal=true],.sent-view,[role=menu]";
  const blockedNow = () =>
    window.getSelection()?.isCollapsed === false || !!document.querySelector(overlay);
  let drag:
    | {
        zone: HTMLElement;
        message: HTMLElement;
        start: PointerEvent;
        width: number;
        distance: number;
        speed: number;
        time: number;
        active: boolean;
      }
    | undefined;
  let swallowClick = false;
  function cancel() {
    const d = drag;
    drag = undefined;
    if (!d?.active) return;
    if (d.zone.hasPointerCapture?.(d.start.pointerId))
      d.zone.releasePointerCapture(d.start.pointerId);
    delete root.dataset.sentDrag;
    d.zone.style.removeProperty("--sent-phase");
    d.zone.style.removeProperty("--sent-x");
    d.zone.style.removeProperty("--sent-fade");
    swallowClick = true;
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      cancel();
      swallowClick = false;
      if (
        !e.isPrimary ||
        e.button !== 0 ||
        e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.metaKey ||
        !(e.target instanceof Element) ||
        e.target.closest(interactive)
      )
        return;
      const message = e.target.closest<HTMLElement>(".message-user:not(.message-handoff)");
      const zone = message?.closest<HTMLElement>(".messages");
      if (
        !message ||
        !zone ||
        !root.contains(zone) ||
        !e.target.closest(".message-body") ||
        blockedNow()
      )
        return;
      drag = {
        zone,
        message,
        start: e,
        width: Math.min(zone.clientWidth || 440, 440),
        distance: 0,
        speed: 0,
        time: e.timeStamp,
        active: false,
      };
    },
    options,
  );
  document.addEventListener(
    "pointermove",
    (e) => {
      const d = drag;
      if (!d || e.pointerId !== d.start.pointerId) return;
      if (!d.message.isConnected || blockedNow() || !(e.buttons & 1)) return cancel();
      const dx = d.start.clientX - e.clientX;
      const dy = Math.abs(d.start.clientY - e.clientY);
      if (!d.active) {
        if (e.timeStamp - d.start.timeStamp > 330 || dx < -4 || (dy > 6 && dy > dx))
          return cancel();
        if (dx < 8 || dx < dy * 1.5) return;
        for (
          let el: Element | null = d.start.target as Element;
          el && el !== d.zone;
          el = el.parentElement
        ) {
          if (
            /auto|scroll/.test(getComputedStyle(el).overflowX) &&
            el.scrollWidth > el.clientWidth + 1
          )
            return cancel();
        }
        d.active = true;
        if (e.pointerType === "mouse" && e.isTrusted) d.zone.setPointerCapture?.(e.pointerId);
        root.dataset.sentDrag = "open";
        warm?.();
      }
      if (e.cancelable) e.preventDefault();
      d.speed = (dx - d.distance) / Math.max(1, e.timeStamp - d.time);
      d.time = e.timeStamp;
      d.distance = Math.max(0, dx);
      paintPull(d.zone, d.width, d.distance, false);
    },
    options,
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      const d = drag;
      if (!d || e.pointerId !== d.start.pointerId) return;
      if (d.active && d.message.isConnected && !blockedNow()) {
        const speed = e.timeStamp - d.time < 100 ? d.speed : 0;
        if (committed(d.distance, d.width, speed)) {
          open(true, {
            y: d.start.clientY,
            phase: phase(d.distance, d.width),
            anchor: d.message.id.slice(4),
          });
        }
      }
      cancel();
    },
    options,
  );
  document.addEventListener(
    "scroll",
    (e) => {
      if (drag && e.target === drag.zone) cancel();
    },
    options,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") cancel();
    },
    options,
  );
  for (const name of ["pointercancel", "contextmenu", "dragstart", "lostpointercapture"])
    document.addEventListener(name, cancel, options);
  root.addEventListener(
    "click",
    (e) => {
      if (!swallowClick || !e.detail) return;
      swallowClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    options,
  );
  window.addEventListener("blur", cancel, { signal: abort.signal });
  return () => {
    abort.abort();
    cancel();
  };
}

export function useDrawerSwipe(
  app: RefObject<HTMLElement | null>,
  enabled: boolean,
  setOpen: (open: boolean) => void,
  setSentOpen?: (open: boolean, pull?: SentPull) => void,
  warmSent?: () => void,
  desktop = false,
) {
  useEffect(() => {
    const root = app.current;
    const drawer = root?.querySelector<HTMLElement>(".sidebar");
    if (!enabled || !root || !drawer) return;
    if (desktop) return setSentOpen && bindDesktopDrag(root, setSentOpen, warmSent);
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
        paintPull(d.surface, d.width, d.distance, d.closing);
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
          if (committed(d.distance, d.width, v))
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
  }, [app, enabled, setOpen, setSentOpen, warmSent, desktop]);
}
