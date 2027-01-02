import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { SurfaceEvent, SurfaceFrameMeta, SurfaceHumanInput } from "./types";
import type { SurfaceRegion } from "yoke-wire/protocol/surface";

type Point = { x: number; y: number };
type SendInput = (input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) => boolean;
type Size = { width: number; height: number };
type OverlayEvent = Extract<SurfaceEvent, { type: "overlay" }>;

export function surfacePoint(
  bounds: DOMRect,
  size: Size,
  x: number,
  y: number,
  clamp = false,
  region?: SurfaceRegion,
): Point | undefined {
  const px = (x - bounds.left) / bounds.width;
  const py = (y - bounds.top) / bounds.height;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;
  if (!clamp && (px < 0 || px >= 1 || py < 0 || py >= 1)) return;
  const point = {
    x: Math.max(0, Math.min(size.width - 1, Math.floor(px * size.width))),
    y: Math.max(0, Math.min(size.height - 1, Math.floor(py * size.height))),
  };
  if (
    region &&
    (point.x < region.x ||
      point.x >= region.x + region.width ||
      point.y < region.y ||
      point.y >= region.y + region.height)
  )
    return;
  return point;
}

function Overlay({ overlay, coordinateSpace, width, height }: Size & OverlayEvent) {
  const { point, endPoint, rect } = overlay;
  const corners = rect ? [rect, { x: rect.x + rect.w, y: rect.y + rect.h }] : [];
  const points = [...corners, point, endPoint];
  const normalized =
    coordinateSpace === "normalized" ||
    (coordinateSpace === undefined &&
      points.every((p) => !p || (p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) &&
      points.some((p) => p && (!Number.isInteger(p.x) || !Number.isInteger(p.y))));
  const scaleX = normalized ? width : 1;
  const scaleY = normalized ? height : 1;
  const tip = endPoint ?? point;
  return (
    <svg
      className="live-viewport-overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {rect && (
        <rect
          x={rect.x * scaleX}
          y={rect.y * scaleY}
          width={rect.w * scaleX}
          height={rect.h * scaleY}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {tip && (
        <line
          x1={tip.x * scaleX}
          y1={tip.y * scaleY}
          x2={tip.x * scaleX}
          y2={tip.y * scaleY}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}

function keyboardInput(event: KeyboardEvent): SurfaceHumanInput | undefined {
  const { key, code, altKey, ctrlKey, metaKey, shiftKey } = event;
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    [
      "Tab",
      "Escape",
      "Shift",
      "Control",
      "Alt",
      "Meta",
      "Dead",
      "Process",
      "Unidentified",
    ].includes(key)
  )
    return;
  if (key === "BrowserBack" || (altKey && key === "ArrowLeft"))
    return { type: "nav", action: "back" };
  if (key === "BrowserForward" || (altKey && key === "ArrowRight"))
    return { type: "nav", action: "forward" };
  if (key === "BrowserHome") return { type: "nav", action: "home" };
  if (key === "BrowserRefresh" || key === "F5") return { type: "nav", action: "reload" };
  if ((ctrlKey || metaKey) && key.toLowerCase() === "v") return;
  if ([...key].length === 1 && !ctrlKey && !altKey && !metaKey) return { type: "text", text: key };
  if (!key) return;
  const modifiers: string[] = [];
  if (altKey) modifiers.push("Alt");
  if (ctrlKey) modifiers.push("Control");
  if (metaKey) modifiers.push("Meta");
  if (shiftKey) modifiers.push("Shift");
  return { type: "key", key, code: code || undefined, modifiers };
}

type Gesture = {
  pointerId: number;
  leaseId: string;
  generation: number;
  frameUrl?: string;
  size: Size;
  bounds: DOMRect;
  point: Point;
  lastRemote: Point;
  x: number;
  y: number;
  time: number;
  button: "left" | "middle" | "right";
  modifiers: string[];
  moved: boolean;
  liveDragging: boolean;
  lastMoveSent: number;
};

function pointerModifiers(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): string[] {
  const modifiers: string[] = [];
  if (event.altKey) modifiers.push("Alt");
  if (event.ctrlKey) modifiers.push("Control");
  if (event.metaKey) modifiers.push("Meta");
  if (event.shiftKey) modifiers.push("Shift");
  return modifiers;
}

function dragDistance(gesture: Gesture, x: number, y: number) {
  return Math.hypot(gesture.x - x, gesture.y - y);
}

export function SurfaceCanvas({
  size,
  canvasRef,
  inspect,
  frame,
  media,
  muted = true,
  overlay,
  title,
  leaseId,
  liveDrag = false,
  sendInput,
  imageLoaded,
  videoReady,
  placeholder,
}: {
  size: Size;
  canvasRef?: RefObject<HTMLDivElement | null>;
  inspect?: (point: Point | undefined) => void;
  frame?: {
    url: string;
    meta: Pick<SurfaceFrameMeta, "width" | "height" | "region">;
    generation: number;
    decoded: boolean;
    coordinatesReady: boolean;
  };
  media?: {
    stream: MediaStream;
    hasVideo: boolean;
    hasAudio: boolean;
    generation: number;
    ready: boolean;
    width?: number;
    height?: number;
  };
  muted?: boolean;
  overlay?: OverlayEvent;
  title: string;
  leaseId?: string;
  liveDrag?: boolean;
  sendInput: SendInput;
  imageLoaded: (url: string, width: number, height: number) => void;
  videoReady?: (stream: MediaStream, width: number, height: number) => void;
  placeholder: string;
}) {
  useLocale();
  const fallbackRef = useRef<HTMLDivElement>(null);
  const ref = canvasRef ?? fallbackRef;
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const lastHoverMove = useRef(0);
  const pendingSpace = useRef(false);
  const send = useRef(sendInput);
  send.current = sendInput;
  const releaseLiveDrag = (point?: Point) => {
    const active = gesture.current;
    if (!active?.liveDragging) return;
    active.liveDragging = false;
    send.current(
      {
        type: "up",
        ...(point ?? active.lastRemote),
        button: active.button,
      },
      active.leaseId,
      active.frameUrl,
    );
  };
  const { width, height } = size;
  const videoActive = Boolean(media?.hasVideo);
  const audioOnly = Boolean(!videoActive && media?.hasAudio);
  const mediaStream = media?.stream;
  const mediaReady = Boolean(media?.ready);
  const mediaGeneration = media?.generation;
  const reportVideoRef = useRef(videoReady);
  reportVideoRef.current = videoReady;
  const pointTarget = !leaseId
    ? undefined
    : videoActive
      ? media?.ready
        ? { generation: media.generation, url: undefined }
        : undefined
      : frame?.decoded && frame.coordinatesReady
        ? { generation: frame.generation, url: frame.url }
        : undefined;
  const frameUrl = pointTarget?.url;
  const region = frame?.meta.region;
  const coverage = mediaReady ? undefined : region;
  const pointActive = Boolean(pointTarget);

  useEffect(() => {
    return () => {
      const active = gesture.current;
      if (active?.liveDragging) {
        active.liveDragging = false;
        send.current(
          { type: "up", ...active.lastRemote, button: active.button },
          active.leaseId,
          active.frameUrl,
        );
      }
      gesture.current = undefined;
    };
  }, [leaseId]);

  useEffect(() => {
    const element = videoActive ? videoRef.current : audioOnly ? audioRef.current : null;
    if (!element) return;
    if (element.srcObject !== (mediaStream ?? null)) element.srcObject = mediaStream ?? null;
    if (mediaStream) void element.play?.()?.catch?.(() => {});
    return () => {
      if (element.srcObject === mediaStream) element.srcObject = null;
    };
  }, [videoActive, audioOnly, mediaStream]);

  useEffect(() => {
    const element = videoActive ? videoRef.current : audioOnly ? audioRef.current : null;
    if (!element) return;
    element.muted = muted;
    if (!muted) void element.play?.()?.catch?.(() => {});
  }, [videoActive, audioOnly, muted]);

  useEffect(() => {
    if (!videoActive || !mediaStream || mediaReady) return;
    const video = videoRef.current;
    if (!video || video.srcObject !== mediaStream) return;
    const decoded = () => {
      if (video.srcObject === mediaStream && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
        reportVideoRef.current?.(mediaStream, video.videoWidth, video.videoHeight);
    };
    decoded();
    if (typeof video.requestVideoFrameCallback !== "function") return;
    const handle = video.requestVideoFrameCallback(decoded);
    return () => video.cancelVideoFrameCallback(handle);
  }, [videoActive, mediaStream, mediaReady, mediaGeneration, width, height]);

  useEffect(() => {
    const stage = ref.current;
    if (!stage || !pointActive || !leaseId) return;
    let rafId: number | undefined;
    let pendingX = 0;
    let pendingY = 0;
    let pendingPoint: Point | undefined;
    const clampDelta = (value: number) => Math.max(-32_768, Math.min(32_768, value));
    const flushWheel = () => {
      rafId = undefined;
      if (!pendingPoint || (pendingX === 0 && pendingY === 0)) return;
      const point = pendingPoint;
      const deltaX = clampDelta(pendingX);
      const deltaY = clampDelta(pendingY);
      pendingX = 0;
      pendingY = 0;
      pendingPoint = undefined;
      send.current({ type: "scroll", ...point, deltaX, deltaY }, leaseId, frameUrl);
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const bounds = stage.getBoundingClientRect();
      const point = surfacePoint(
        bounds,
        { width, height },
        event.clientX,
        event.clientY,
        false,
        coverage,
      );
      if (!point) return;
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      const deltaX = clampDelta(event.deltaX * factor);
      const deltaY = clampDelta(event.deltaY * factor);
      if (rafId === undefined) {
        if (send.current({ type: "scroll", ...point, deltaX, deltaY }, leaseId, frameUrl)) {
          event.preventDefault();
          event.stopPropagation();
          if (typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(flushWheel);
          }
        }
      } else {
        pendingPoint = point;
        pendingX = clampDelta(pendingX + deltaX);
        pendingY = clampDelta(pendingY + deltaY);
        event.preventDefault();
        event.stopPropagation();
      }
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => {
      stage.removeEventListener("wheel", wheel);
      if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [pointActive, frameUrl, leaseId, width, height, ref, coverage]);

  const box = region
    ? size
    : videoActive && media?.width && media?.height
      ? { width: media.width, height: media.height }
      : (frame?.meta ?? size);
  const empty = !frame && !media?.ready;
  const reportVideo = (video: HTMLVideoElement) => {
    if (!mediaStream || video.srcObject !== mediaStream) return;
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
      videoReady?.(mediaStream, video.videoWidth, video.videoHeight);
    else if (mediaReady) videoReady?.(mediaStream, 0, 0);
  };
  return (
    <div
      ref={ref}
      role="group"
      aria-label={uiText("parameterScreen", { arg1: title })}
      tabIndex={leaseId ? 0 : undefined}
      className="live-viewport-canvas"
      data-empty={(empty && !overlay) || undefined}
      data-interactive={pointActive || undefined}
      style={
        {
          "--live-viewport-ratio": box.width / box.height,
        } as CSSProperties
      }
      onPointerDown={(event) => {
        if (event.pointerType === "touch" && !event.isPrimary) {
          gesture.current = undefined;
          return;
        }
        if (event.defaultPrevented || event.button === 1) return;
        if (inspect)
          inspect(
            surfacePoint(
              event.currentTarget.getBoundingClientRect(),
              size,
              event.clientX,
              event.clientY,
            ),
          );
        if (!pointTarget || !leaseId || event.isPrimary === false || gesture.current) return;
        const button = (["left", "middle", "right"] as const)[event.button];
        if (!button) return;
        const { currentTarget, pointerId, clientX: x, clientY: y, timeStamp: time } = event;
        const bounds = currentTarget.getBoundingClientRect();
        const point = surfacePoint(bounds, size, x, y, false, coverage);
        if (!point) return;
        event.preventDefault();
        currentTarget.focus({ preventScroll: true });
        currentTarget.setPointerCapture?.(pointerId);
        gesture.current = {
          pointerId,
          leaseId,
          generation: pointTarget.generation,
          frameUrl: pointTarget.url,
          size,
          bounds,
          point,
          lastRemote: point,
          x,
          y,
          time,
          button,
          modifiers: pointerModifiers(event),
          moved: false,
          liveDragging: false,
          lastMoveSent: 0,
        };
      }}
      onPointerMove={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (inspect) inspect(surfacePoint(bounds, size, event.clientX, event.clientY));
        const active = gesture.current;
        if (active?.pointerId === event.pointerId) {
          const dragged = dragDistance(active, event.clientX, event.clientY) >= 5;
          if (liveDrag && (active.liveDragging || dragged)) {
            const point = surfacePoint(bounds, size, event.clientX, event.clientY, true, coverage);
            if (!active.liveDragging) {
              active.moved = true;
              active.liveDragging = true;
              active.lastMoveSent = event.timeStamp;
              active.lastRemote = point ?? active.point;
              send.current(
                {
                  type: "down",
                  ...active.point,
                  button: active.button,
                  ...(active.modifiers.length && { modifiers: active.modifiers }),
                },
                active.leaseId,
                pointTarget?.url,
              );
              if (point && (point.x !== active.point.x || point.y !== active.point.y)) {
                send.current({ type: "move", ...point }, active.leaseId, pointTarget?.url);
              }
            } else if (
              point &&
              (point.x !== active.lastRemote.x || point.y !== active.lastRemote.y) &&
              event.timeStamp - active.lastMoveSent >= 16
            ) {
              active.lastMoveSent = event.timeStamp;
              active.lastRemote = point;
              send.current({ type: "move", ...point }, active.leaseId, pointTarget?.url);
            }
          } else if (dragged) {
            active.moved = true;
          }
        } else if (
          !active &&
          liveDrag &&
          videoActive &&
          mediaReady &&
          pointTarget &&
          leaseId &&
          event.pointerType === "mouse" &&
          event.timeStamp - lastHoverMove.current >= 30
        ) {
          const hover = surfacePoint(bounds, size, event.clientX, event.clientY, false, coverage);
          if (hover) {
            lastHoverMove.current = event.timeStamp;
            send.current({ type: "move", ...hover }, leaseId, pointTarget.url);
          }
        }
      }}
      onPointerLeave={() => inspect?.(undefined)}
      onPointerUp={(event) => {
        const active = gesture.current;
        if (!active || active.pointerId !== event.pointerId) return;
        gesture.current = undefined;
        if (active.liveDragging) {
          const bounds = event.currentTarget.getBoundingClientRect();
          const endPoint =
            surfacePoint(bounds, size, event.clientX, event.clientY, true, coverage) ??
            active.lastRemote;
          active.liveDragging = false;
          sendInput(
            { type: "up", ...endPoint, button: active.button },
            active.leaseId,
            active.frameUrl,
          );
          return;
        }
        if (
          !pointTarget ||
          active.leaseId !== leaseId ||
          active.generation !== pointTarget.generation ||
          active.size.width !== width ||
          active.size.height !== height
        )
          return;
        const { clientX, clientY, currentTarget } = event;
        const bounds = currentTarget.getBoundingClientRect();
        if (
          bounds.x !== active.bounds.x ||
          bounds.y !== active.bounds.y ||
          bounds.width !== active.bounds.width ||
          bounds.height !== active.bounds.height
        )
          return;
        const dragged = dragDistance(active, clientX, clientY) >= 5;
        const point = surfacePoint(bounds, size, clientX, clientY, dragged, coverage);
        const from = surfacePoint(bounds, size, active.x, active.y, false, coverage);
        if (!point || !from) return;
        if (dragged && active.button === "left") {
          sendInput(
            {
              type: "swipe",
              x1: active.point.x,
              y1: active.point.y,
              x2: point.x,
              y2: point.y,
              durationMs: Math.max(1, Math.min(2000, Math.round(event.timeStamp - active.time))),
            },
            leaseId,
            pointTarget.url,
          );
        } else if (!dragged && !active.moved) {
          sendInput(
            {
              type: "click",
              ...point,
              button: active.button,
              ...(active.modifiers.length && { modifiers: active.modifiers }),
            },
            leaseId,
            pointTarget.url,
          );
        }
      }}
      onPointerCancel={() => {
        releaseLiveDrag();
        gesture.current = undefined;
      }}
      onLostPointerCapture={() => {
        releaseLiveDrag();
        gesture.current = undefined;
      }}
      onContextMenu={(event) => {
        if (pointTarget) event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (!leaseId) return;
        if (event.code === "Space") {
          if (!event.repeat)
            pendingSpace.current = !event.ctrlKey && !event.metaKey && !event.altKey;
          if (pendingSpace.current) return;
        }
        const input = keyboardInput(event);
        if (input && sendInput(input, leaseId)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyUp={(event) => {
        if (event.code !== "Space") return;
        const local = pendingSpace.current;
        pendingSpace.current = false;
        if (
          leaseId &&
          local &&
          !event.defaultPrevented &&
          sendInput({ type: "text", text: " " }, leaseId)
        )
          event.preventDefault();
      }}
      onBlur={() => {
        pendingSpace.current = false;
      }}
      onPaste={(event) => {
        const text = event.clipboardData.getData("text/plain");
        if (leaseId && text && sendInput({ type: "text", text, source: "clipboard" }, leaseId)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {videoActive && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted}
          aria-label={uiText("parameterRemoteScreen", { arg1: title })}
          onLoadedMetadata={({ currentTarget }) => reportVideo(currentTarget)}
          onLoadedData={({ currentTarget }) => reportVideo(currentTarget)}
          onPlaying={({ currentTarget }) => reportVideo(currentTarget)}
          onResize={({ currentTarget }) => reportVideo(currentTarget)}
        />
      )}
      {frame && (!mediaReady || region) && (
        <img
          key={frame.url}
          src={frame.url}
          alt={uiText("parameterRemoteScreen", { arg1: title })}
          draggable={false}
          style={
            region && {
              inset: "auto",
              left: `${(region.x / width) * 100}%`,
              top: `${(region.y / height) * 100}%`,
              width: `${(region.width / width) * 100}%`,
              height: `${(region.height / height) * 100}%`,
            }
          }
          onLoad={({ currentTarget: image }) => {
            const loaded = () => imageLoaded(frame.url, image.naturalWidth, image.naturalHeight);
            if (!image.naturalWidth || !image.naturalHeight || typeof image.decode !== "function")
              loaded();
            else void image.decode().then(loaded, () => imageLoaded(frame.url, 0, 0));
          }}
          onError={() => imageLoaded(frame.url, 0, 0)}
        />
      )}
      {empty && <span className="live-viewport-placeholder">{placeholder}</span>}
      {audioOnly && <audio ref={audioRef} autoPlay muted={muted} aria-hidden="true" />}
      {overlay && <Overlay key={overlay.overlay.seq} {...overlay} width={width} height={height} />}
    </div>
  );
}
