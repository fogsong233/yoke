import type { PanzoomObject } from "@panzoom/panzoom";
import Panzoom from "@panzoom/panzoom/dist/panzoom.es.js";
import { useLayoutEffect, useRef, useState } from "react";
import { viewportUnits, type SurfaceViewport } from "yoke-wire/protocol/surface";

type Tool = "input" | "pan" | "inspect";
type ZoomCommand = "fit" | "in" | "out" | number;
type Position = { x: number; y: number };

// A fitted portrait screen can have horizontal gutters while its height already fills the pane.
// The two axes become pannable independently as the scaled frame reaches each edge.
function offset(travel: number, frame: number, viewport: number, scale: number) {
  const limit = Math.max(0, (frame - viewport / scale) / 2);
  return Math.max(-limit, Math.min(limit, travel));
}

export function useSurfaceZoom(
  display: { width?: number; height?: number } | undefined,
  leaseId: string | undefined,
  enlarged: boolean,
  quality: SurfaceViewport["quality"] = "auto",
  onViewport: (viewport?: SurfaceViewport) => void = () => {},
  reportFit = false,
) {
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<PanzoomObject | null>(null);
  const fitScale = useRef(0);
  const [percent, setPercent] = useState<number>();
  const [choice, setChoice] = useState<{ leaseId?: string; tool: Tool }>();
  const [pixel, setPixel] = useState<Position>();
  const latest = useRef({ quality, onViewport, reportFit });
  latest.current = { quality, onViewport, reportFit };
  const report = useRef<() => void>(() => {});
  const width = display?.width;
  const height = display?.height;
  const tool = choice && choice.leaseId === leaseId ? choice.tool : leaseId ? "input" : "pan";

  useLayoutEffect(() => {
    setPixel(undefined);
  }, [width, height, leaseId]);

  // Changing video resolution must not turn a local drag into remote input.
  useLayoutEffect(() => {
    setChoice(undefined);
  }, [leaseId]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const stage = element?.parentElement;
    setPercent(undefined);
    if (!element || !stage || !width || !height) return;
    let disposed = false;
    let viewportTimer: ReturnType<typeof setTimeout>;
    report.current = () => {
      clearTimeout(viewportTimer);
      viewportTimer = setTimeout(() => {
        if (disposed) return;
        const bounds = element.getBoundingClientRect();
        const window = stage.getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0 || window.width <= 0 || window.height <= 0)
          return;
        const px = devicePixelRatio || 1;
        const edge = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * viewportUnits);
        const region = {
          left: edge((window.left - bounds.left) / bounds.width),
          top: edge((window.top - bounds.top) / bounds.height),
          right: edge((window.right - bounds.left) / bounds.width),
          bottom: edge((window.bottom - bounds.top) / bounds.height),
        };
        if (region.left >= region.right || region.top >= region.bottom) return;
        const cropped =
          region.left > 0 ||
          region.top > 0 ||
          region.right < viewportUnits ||
          region.bottom < viewportUnits;
        latest.current.onViewport(
          cropped || latest.current.quality !== "auto" || latest.current.reportFit
            ? {
                quality: latest.current.quality,
                width: Math.min(16384, Math.ceil(Math.min(window.width, bounds.width) * px)),
                height: Math.min(16384, Math.ceil(Math.min(window.height, bounds.height) * px)),
                ...(cropped && { region }),
              }
            : undefined,
        );
      }, 120);
    };
    fitScale.current = 0;
    let fittedHeight = 0;
    const panzoom = Panzoom(element, {
      minScale: 1,
      maxScale: 16,
      step: 0.55,
      cursor: "",
      animate: false,
      noBind: true,
      panOnlyWhenZoomed: true,
      // React still needs pointer events for input. A second touch cancels that gesture.
      handleStartEvent(event) {
        event.preventDefault();
      },
      setTransform(node, { x, y, scale }) {
        if (disposed) return;
        const left = offset(x, fitScale.current * width, stage.clientWidth, scale);
        const top = offset(y, fittedHeight, stage.clientHeight, scale);
        node.style.transform = `scale(${scale}) translate(${left}px, ${top}px)`;
        report.current();
        // Keep Panzoom's next drag origin in sync even when the last drag hit an edge.
        const current = panzoom.getPan();
        if (
          (x !== left || y !== top) &&
          current.x === x &&
          current.y === y &&
          panzoom.getScale() === scale
        ) {
          panzoom.pan(left, top, { force: true });
        }
        setPercent(
          scale !== 1 && fitScale.current > 0
            ? Math.max(1, Math.round(scale * fitScale.current * 100))
            : undefined,
        );
      },
    });
    instance.current = panzoom;

    function resize(entries?: ResizeObserverEntry[]) {
      if (!element?.offsetWidth || !width) return;
      const previous = fitScale.current;
      // offsetWidth rounds to a CSS pixel. At 4K a fractional fit can lose several real pixels.
      const bounds = entries?.find((e) => e.target === element)?.contentRect;
      const base = (fitScale.current = bounds?.width
        ? bounds.width / width
        : previous || element.offsetWidth / width);
      fittedHeight = bounds?.height || fittedHeight || element.offsetHeight;
      panzoom.setOptions({ minScale: Math.min(1, 0.5 / base), maxScale: Math.max(4, 4 / base) });
      const current = panzoom.getScale();
      panzoom.zoom(previous && current !== 1 ? (current * previous) / base : current);
      report.current();
    }
    resize();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    observer?.observe(element);
    observer?.observe(stage);
    return () => {
      disposed = true;
      clearTimeout(viewportTimer);
      report.current = () => {};
      observer?.disconnect();
      panzoom.destroy();
      panzoom.resetStyle();
      element.style.transform = "";
      instance.current = null;
    };
  }, [width, height, enlarged]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const panzoom = instance.current;
    if (!element || !panzoom) return;
    const active = new Map<number, PointerEvent>();
    const touches = new Map<number, PointerEvent>();
    let space = false;
    let dragged = false;
    function start(event: PointerEvent) {
      active.set(event.pointerId, event);
      panzoom?.handleDown(event);
    }
    function down(event: PointerEvent) {
      if (event.pointerType === "touch") {
        touches.set(event.pointerId, event);
        if (touches.size > 1) {
          for (const touch of touches.values()) if (!active.has(touch.pointerId)) start(touch);
          return;
        }
      }
      if (tool === "pan" || event.button === 1 || space) {
        event.preventDefault();
        element?.focus({ preventScroll: true });
        if (space) dragged = true;
        start(event);
      }
    }
    function move(event: PointerEvent) {
      if (touches.has(event.pointerId)) touches.set(event.pointerId, event);
      if (active.has(event.pointerId)) panzoom?.handleMove(event);
    }
    function up(event: PointerEvent) {
      touches.delete(event.pointerId);
      if (active.delete(event.pointerId)) panzoom?.handleUp(event);
    }
    const keyDown = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        event.target !== element ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (!space) dragged = false;
      space = true;
      event.preventDefault();
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !space) return;
      space = false;
      if (dragged) event.preventDefault();
    };
    const blur = () => {
      space = false;
    };
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented) return;
      if (!event.ctrlKey && !event.metaKey && (space || (event.deltaMode === 0 && event.deltaX))) {
        if (space) dragged = true;
        const { x, y } = panzoom.getPan();
        const scale = panzoom.getScale();
        panzoom.pan(x - event.deltaX / scale, y - event.deltaY / scale);
        event.preventDefault();
      } else if (tool !== "input" || event.ctrlKey || event.metaKey) panzoom.zoomWithWheel(event);
      else return;
      setPixel(undefined);
    };
    element.addEventListener("pointerdown", down);
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    element.addEventListener("keydown", keyDown);
    element.addEventListener("keyup", keyUp);
    element.addEventListener("blur", blur);
    element.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => {
      for (const event of active.values()) panzoom.handleUp(event);
      element.removeEventListener("pointerdown", down);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      element.removeEventListener("keydown", keyDown);
      element.removeEventListener("keyup", keyUp);
      element.removeEventListener("blur", blur);
      element.removeEventListener("wheel", wheel, true);
    };
  }, [width, height, enlarged, tool]);

  useLayoutEffect(() => {
    report.current();
  }, [quality, reportFit]);

  function zoom(command: ZoomCommand) {
    const panzoom = instance.current;
    if (!panzoom || !fitScale.current) return;
    setPixel(undefined);
    switch (command) {
      case "fit":
        panzoom.reset({ animate: false });
        break;
      case "in":
        panzoom.zoomIn({ animate: false });
        break;
      case "out":
        panzoom.zoomOut({ animate: false });
        break;
      default:
        panzoom.zoom(command / (100 * fitScale.current));
    }
  }

  function toggle(next: "pan" | "inspect") {
    setPixel(undefined);
    setChoice(next === tool ? undefined : { leaseId, tool: next });
  }

  return {
    canvas,
    percent,
    tool,
    toggle,
    pixel,
    setPixel,
    zoom,
    canChoosePan: !!leaseId || tool === "inspect",
  };
}
