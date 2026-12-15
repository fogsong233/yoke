import { committed, interactive, paintPull, phase, type SentPull } from "./pull";

export function bindDesktopDrag(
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
