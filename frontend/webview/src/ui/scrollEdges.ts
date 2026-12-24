import { useLayoutEffect, type RefObject } from "react";

export function useScrollEdges(scroller: RefObject<HTMLElement | null>, change?: unknown) {
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    function sync() {
      if (!element?.parentElement) return;
      const { scrollWidth, scrollLeft, clientWidth } = element;
      element.parentElement.dataset.scrollStart = String(scrollLeft > 1);
      element.parentElement.dataset.scrollEnd = String(scrollLeft + clientWidth < scrollWidth - 1);
    }
    sync();
    element.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sync);
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    return () => {
      observer?.disconnect();
      element.removeEventListener("scroll", sync);
    };
  }, [scroller, change]);
}
