import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";

function excluded(e: MouseEvent<HTMLElement>) {
  const target = e.target;
  if (!(target instanceof Element)) return true;
  const control = target.closest(
    "button,a,input,select,textarea,[contenteditable=true],[role=button],[data-no-hold]",
  );
  return !!control && control !== e.currentTarget && e.currentTarget.contains(control);
}

export function useLongPress(onHold: () => void, enabled = true) {
  const stop = useRef<(() => void) | null>(null);
  const suppress = useRef(false);
  useEffect(() => {
    const reset = () => {
      stop.current?.();
      suppress.current = false;
    };
    return reset;
  }, [enabled]);

  const confirm = (target: HTMLElement, vibrate: boolean) => {
    stop.current?.();
    suppress.current = true;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && target.contains(selection.anchorNode)) return;
    if (vibrate) navigator.vibrate?.(12);
    onHold();
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    stop.current?.();
    suppress.current = e.isPrimary === false;
    if (!enabled || suppress.current || e.button > 0 || excluded(e)) return;
    const { clientX, clientY, pointerId, currentTarget } = e;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const timer = window.setTimeout(() => confirm(currentTarget, true), 480);
    const end = () => {
      window.clearTimeout(timer);
      controller.abort();
      stop.current = null;
    };
    const cancel = () => {
      suppress.current = true;
      end();
    };
    stop.current = end;
    const moved = (event: PointerEvent) =>
      event.pointerId !== pointerId ||
      Math.hypot(event.clientX - clientX, event.clientY - clientY) > 9;
    document.addEventListener("pointerdown", cancel, options);
    document.addEventListener("pointercancel", cancel, options);
    document.addEventListener("scroll", cancel, options);
    window.addEventListener("blur", cancel, { signal: controller.signal });
    document.addEventListener("pointerup", (event) => (moved(event) ? cancel() : end()), options);
    document.addEventListener(
      "pointermove",
      (event) => {
        if (moved(event)) cancel();
      },
      options,
    );
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (!enabled || excluded(e)) return;
    e.preventDefault();
    if (!suppress.current) confirm(e.currentTarget, !!stop.current);
  };
  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    if (!enabled || !suppress.current || !e.detail || excluded(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return { onPointerDown, onContextMenu, onClickCapture };
}
