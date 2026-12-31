import { useEffect, useRef, useState, type ReactNode } from "react";
import { t as uiText, useLocale } from "../i18n";
import { Icon } from "../ui/icons";
import type { useSurfaceZoom } from "./useSurfaceZoom";
import { surfaceQuality, type SurfaceQuality } from "yoke-wire/protocol/surface";

type View = ReturnType<typeof useSurfaceZoom>;
type Menu = "scale" | "tools";
const qualityLabels = {
  auto: "remoteQualityAuto",
  original: "remoteQualityOriginal",
  sharp: "remoteQualitySharp",
  smooth: "remoteQualitySmooth",
} as const satisfies Record<SurfaceQuality, string>;

function ToolIcon({ hand = false }: { hand?: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d={
          hand
            ? "M5 7.2V3.65a1.1 1.1 0 0 1 2.2 0V7m0-3.35V2.3a1.1 1.1 0 0 1 2.2 0V7m0-3.6a1.1 1.1 0 0 1 2.2 0v4.2m0-2.8a1.1 1.1 0 0 1 2.2 0V9c0 3.3-1.6 5.5-5 5.5-2.3 0-3.2-1.2-4.5-3L2 8.1c-.9-1.4.6-2.6 1.7-1.6L5 7.8v-.6"
            : "M8 1v4m0 6v4M1 8h4m6 0h4m-1.8 0a5.2 5.2 0 1 1-10.4 0 5.2 5.2 0 0 1 10.4 0Z"
        }
      />
    </svg>
  );
}

export function SurfaceTools({
  view,
  ready,
  title,
  size,
  quality,
  changeQuality,
  children,
}: {
  view: View;
  ready: boolean;
  title: string;
  size?: { width?: number; height?: number };
  quality?: SurfaceQuality;
  changeQuality?: (quality: SurfaceQuality) => void;
  children: ReactNode;
}) {
  useLocale();
  const [menu, setMenu] = useState<Menu>();
  const controls = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const toggle = (key: Menu, button: HTMLButtonElement) => {
    opener.current = button;
    setMenu(menu === key ? undefined : key);
  };
  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && !controls.current?.contains(e.target)) setMenu(undefined);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [menu]);
  useEffect(() => {
    if (!ready) setMenu(undefined);
  }, [ready]);
  const dismiss = () => {
    setMenu(undefined);
    opener.current?.focus({ preventScroll: true });
  };
  const choose = (level: Parameters<View["zoom"]>[0]) => {
    view.zoom(level);
    dismiss();
  };
  return (
    <div
      className="live-viewport-tools live-display-tools"
      ref={controls}
      onKeyDown={(event) => {
        if (menu && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      {ready && (
        <>
          <button
            type="button"
            className="live-scale"
            aria-expanded={menu === "scale"}
            aria-label={uiText("surfaceScale")}
            onClick={(e) => toggle("scale", e.currentTarget)}
          >
            {view.percent ? `${view.percent}%` : uiText("fit")}{" "}
            <Icon name="chevronDown" size={12} />
          </button>
          <button
            type="button"
            title={uiText("panSurface")}
            disabled={!view.canChoosePan}
            aria-pressed={view.tool === "pan"}
            onClick={() => {
              setMenu(undefined);
              view.toggle("pan");
            }}
          >
            <ToolIcon hand />
          </button>
        </>
      )}
      <button
        type="button"
        title={uiText("displayTools")}
        aria-expanded={menu === "tools"}
        onClick={(e) => toggle("tools", e.currentTarget)}
      >
        <Icon name="more" />
      </button>
      <div className="live-display-list" hidden={menu !== "tools"}>
        <div className="live-display-details">
          <strong>{title}</strong>
          <div>
            {!!size?.width && !!size.height && (
              <span>
                {size.width} × {size.height}
              </span>
            )}
          </div>
        </div>
        {quality && (
          <select
            aria-label={uiText("remoteQuality")}
            value={quality}
            onChange={(event) => changeQuality?.(surfaceQuality.parse(event.target.value))}
          >
            {surfaceQuality.options.map((mode) => (
              <option key={mode} value={mode}>
                {uiText(qualityLabels[mode])}
              </option>
            ))}
          </select>
        )}
        {ready && (
          <>
            <button type="button" onClick={() => choose(view.percent ? "fit" : 100)}>
              <Icon name="fit" />
              {view.percent ? uiText("clickToFitToPane") : uiText("viewAt11ActualSize")}
            </button>
            <button type="button" onClick={() => view.zoom("in")}>
              <Icon name="plus" />
              {uiText("zoomIn")}
            </button>
            <button type="button" onClick={() => view.zoom("out")}>
              <span aria-hidden="true">−</span>
              {uiText("zoomOut")}
            </button>
            <button
              type="button"
              aria-pressed={view.tool === "inspect"}
              onClick={() => {
                view.toggle("inspect");
                dismiss();
              }}
            >
              <ToolIcon />
              {uiText("inspectPixels")}
            </button>
          </>
        )}
      </div>
      {menu === "scale" && (
        <div className="live-display-list live-scale-list">
          {(["fit", 50, 75, 100, 150, 200, 400] as const).map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={value === (view.percent ?? "fit")}
              onClick={() => choose(value)}
            >
              {value === "fit" ? uiText("fit") : `${value}%`}
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}
