import { useRef, type CSSProperties } from "react";

export function Divider({
  label,
  vertical,
  value,
  min,
  max,
  reset,
  onChange,
  onPreview,
  style,
  className,
}: {
  label: string;
  vertical: boolean;
  value: number;
  min: number;
  max: number;
  reset: number;
  onChange: (next: number) => void;
  onPreview?: (value?: number) => void;
  style?: CSSProperties;
  className?: string;
}) {
  const drag = useRef<{ id: number; start: number; value: number; next: number }>(null);
  const axis = vertical ? "clientX" : "clientY";
  function bound(next: number) {
    return Math.max(min, Math.min(max, next));
  }
  function end(apply: boolean) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    onPreview?.();
    if (apply && onPreview && d.next !== d.value) onChange(d.next);
    if (!apply && !onPreview) onChange(d.value);
  }
  return (
    <div
      className={className ? `divider ${className}` : "divider"}
      style={style}
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.ceil(min)}
      aria-valuemax={Math.floor(max)}
      tabIndex={0}
      onDoubleClick={() => onChange(bound(reset))}
      onKeyDown={(e) => {
        if (e.key === "Escape" && drag.current) {
          e.preventDefault();
          end(false);
          return;
        }
        const next = {
          Home: min,
          End: max,
          ArrowLeft: vertical ? value - 12 : undefined,
          ArrowRight: vertical ? value + 12 : undefined,
          ArrowUp: vertical ? undefined : value - 12,
          ArrowDown: vertical ? undefined : value + 12,
        }[e.key];
        if (next !== undefined) {
          e.preventDefault();
          onChange(bound(next));
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        drag.current = { id: e.pointerId, start: e[axis], value, next: value };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        d.next = bound(d.value + e[axis] - d.start);
        (onPreview ?? onChange)(d.next);
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) end(true);
      }}
      onPointerCancel={(e) => {
        if (drag.current?.id === e.pointerId) end(false);
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.id === e.pointerId) end(false);
      }}
    />
  );
}
