import { t as uiText, useLocale } from "../i18n";
import {
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { SurfaceEvent, SurfaceHumanInput } from "./types";

type Point = { x: number; y: number };
type SendInput = (input: SurfaceHumanInput, leaseId?: string, frameUrl?: string) => boolean;
type Size = { width: number; height: number };
type OverlayEvent = Extract<SurfaceEvent, { type: "overlay" }>;

function surfacePoint(
  bounds: DOMRect,
  size: Size,
  x: number,
  y: number,
  clamp = false,
): Point | undefined {
  const px = (x - bounds.left) / bounds.width;
  const py = (y - bounds.top) / bounds.height;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;
  if (!clamp && (px < 0 || px >= 1 || py < 0 || py >= 1)) return;
  return {
    x: Math.max(0, Math.min(size.width - 1, Math.floor(px * size.width))),
    y: Math.max(0, Math.min(size.height - 1, Math.floor(py * size.height))),
  };
}

function Overlay({ overlay, coordinateSpace, width, height }: Size & OverlayEvent) {
  const marker = useId();
  const { point, endPoint, rect, action } = overlay;
  const corners = rect ? [rect, { x: rect.x + rect.w, y: rect.y + rect.h }] : [];
  const points = [...corners, point, endPoint];
  const normalized =
    coordinateSpace === "normalized" ||
    (coordinateSpace === undefined &&
      points.every((p) => !p || (p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) &&
      points.some((p) => p && (!Number.isInteger(p.x) || !Number.isInteger(p.y))));
  const scaleX = normalized ? width : 1;
  const scaleY = normalized ? height : 1;
  const radius = Math.min(width, height) * 0.022;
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
      {point && endPoint && (
        <>
          <defs>
            <marker
              id={marker}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M 0 0 L 8 4 L 0 8 Z" />
            </marker>
          </defs>
          <line
            x1={point.x * scaleX}
            y1={point.y * scaleY}
            x2={endPoint.x * scaleX}
            y2={endPoint.y * scaleY}
            markerEnd={`url(#${marker})`}
            vectorEffect="non-scaling-stroke"
          />
        </>
      )}
      {point && (action === "click" || action === "tap") && (
        <circle
          className="live-viewport-ripple"
          cx={point.x * scaleX}
          cy={point.y * scaleY}
          r={radius}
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
  size: Size;
  bounds: DOMRect;
  point: Point;
  x: number;
  y: number;
  time: number;
  button: "left" | "middle" | "right";
  moved: boolean;
};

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
    meta: Size;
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
  const send = useRef(sendInput);
  send.current = sendInput;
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
  const pointActive = Boolean(pointTarget);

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
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.defaultPrevented) return;
      const bounds = stage.getBoundingClientRect();
      const point = surfacePoint(bounds, { width, height }, event.clientX, event.clientY);
      if (!point) return;
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      const deltaX = Math.max(-32_768, Math.min(32_768, event.deltaX * factor));
      const deltaY = Math.max(-32_768, Math.min(32_768, event.deltaY * factor));
      if (send.current({ type: "scroll", ...point, deltaX, deltaY }, leaseId, frameUrl)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [pointActive, frameUrl, leaseId, width, height, ref]);

  const box =
    videoActive && media?.width && media?.height
      ? { width: media.width, height: media.height }
      : (frame?.meta ?? size);
  const empty = videoActive ? !media?.ready : !frame;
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
        const point = surfacePoint(bounds, size, x, y);
        if (!point) return;
        event.preventDefault();
        currentTarget.focus({ preventScroll: true });
        currentTarget.setPointerCapture?.(pointerId);
        gesture.current = {
          pointerId,
          leaseId,
          generation: pointTarget.generation,
          size,
          bounds,
          point,
          x,
          y,
          time,
          button,
          moved: false,
        };
      }}
      onPointerMove={(event) => {
        if (inspect)
          inspect(
            surfacePoint(
              event.currentTarget.getBoundingClientRect(),
              size,
              event.clientX,
              event.clientY,
            ),
          );
        const active = gesture.current;
        if (
          active?.pointerId === event.pointerId &&
          dragDistance(active, event.clientX, event.clientY) >= 5
        )
          active.moved = true;
      }}
      onPointerLeave={() => inspect?.(undefined)}
      onPointerUp={(event) => {
        const active = gesture.current;
        if (!active || active.pointerId !== event.pointerId) return;
        gesture.current = undefined;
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
        const point = surfacePoint(bounds, size, clientX, clientY, dragged);
        if (!point) return;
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
          sendInput({ type: "click", ...point, button: active.button }, leaseId, pointTarget.url);
        }
      }}
      onPointerCancel={() => {
        gesture.current = undefined;
      }}
      onLostPointerCapture={() => {
        gesture.current = undefined;
      }}
      onContextMenu={(event) => {
        if (pointTarget) event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (!leaseId) return;
        const input = keyboardInput(event);
        if (input && sendInput(input, leaseId)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPaste={(event) => {
        const text = event.clipboardData.getData("text/plain");
        if (leaseId && text && sendInput({ type: "text", text, source: "clipboard" }, leaseId)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {videoActive ? (
        <>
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
          {!media?.ready && <span className="live-viewport-placeholder">{placeholder}</span>}
        </>
      ) : frame ? (
        <img
          key={frame.url}
          src={frame.url}
          alt={uiText("parameterRemoteScreen", { arg1: title })}
          draggable={false}
          onLoad={({ currentTarget: image }) => {
            const loaded = () => imageLoaded(frame.url, image.naturalWidth, image.naturalHeight);
            if (!image.naturalWidth || !image.naturalHeight || typeof image.decode !== "function")
              loaded();
            else void image.decode().then(loaded, () => imageLoaded(frame.url, 0, 0));
          }}
          onError={() => imageLoaded(frame.url, 0, 0)}
        />
      ) : (
        <span className="live-viewport-placeholder">{placeholder}</span>
      )}
      {audioOnly && <audio ref={audioRef} autoPlay muted={muted} aria-hidden="true" />}
      {overlay && <Overlay key={overlay.overlay.seq} {...overlay} width={width} height={height} />}
    </div>
  );
}
