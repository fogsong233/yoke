import type { PanzoomObject } from "@panzoom/panzoom";
import Panzoom from "@panzoom/panzoom/dist/panzoom.es.js";
import { useLayoutEffect, useRef, useState } from "react";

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
) {
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<PanzoomObject | null>(null);
  const fitScale = useRef(0);
  const [percent, setPercent] = useState<number>();
  const [choice, setChoice] = useState<{ leaseId?: string; tool: Tool }>();
  const [pixel, setPixel] = useState<Position>();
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
    fitScale.current = 0;
    let fittedHeight = 0;
    const panzoom = Panzoom(element, {
      minScale: 1,
      maxScale: 16,
      step: 0.55,
      cursor: "",
      animate: false,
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
    }
    resize();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    observer?.observe(element);
    observer?.observe(stage);
    return () => {
      disposed = true;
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
    panzoom.setOptions({ disablePan: tool !== "pan" });
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || (tool === "input" && !event.ctrlKey)) return;
      panzoom.zoomWithWheel(event);
      event.stopPropagation();
      setPixel(undefined);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [width, height, enlarged, tool]);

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
