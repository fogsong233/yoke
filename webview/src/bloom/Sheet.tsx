import { useCallback, useRef, type RefObject } from "react";
import { BloomIcon } from "./Art";
import { Appearance } from "../workspace/Appearance";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { updateAppearance } from "../appearance";

export function useSheetDismiss(
  ref: RefObject<HTMLElement | null>,
  close: () => void,
  enabled = true,
) {
  return useCallback(() => {
    const sheet = ref.current;
    if (sheet?.inert) return;
    if (
      !enabled ||
      !sheet?.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      close();
      return;
    }
    const { translate, transform } = getComputedStyle(sheet);
    const timing = {
      duration: 245,
      easing: "cubic-bezier(.32,0,.65,.55)",
      fill: "forwards",
    } as const;
    sheet.inert = true;
    const motion = sheet.animate(
      [
        { translate, transform },
        { translate: "0 105%", transform: "none" },
      ],
      timing,
    );
    const scrim =
      sheet.parentElement!.querySelector(".agent-popover-scrim") ?? sheet.parentElement!;
    scrim.animate(
      { backgroundColor: "transparent", backdropFilter: "blur(0px) saturate(100%)" },
      timing,
    );
    const finish = () => {
      if (ref.current === sheet) close();
    };
    void motion.finished.then(finish, finish);
  }, [ref, close, enabled]);
}

export function SheetHandle({ title, close }: { title: string; close: () => void }) {
  const drag = useRef<{ id: number; y: number; at: number; distance: number } | null>(null);
  return (
    <div
      className="bloom-handle"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
        e.currentTarget.parentElement!.style.transition = "none";
        drag.current = { id: e.pointerId, y: e.clientY, at: e.timeStamp, distance: 0 };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        d.distance = Math.max(0, e.clientY - d.y);
        e.currentTarget.parentElement!.style.translate = `0 ${d.distance}px`;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const sheet = e.currentTarget.parentElement!;
        drag.current = null;
        if (
          d.distance > Math.min(128, sheet.offsetHeight * 0.26) ||
          (d.distance > 25 && d.distance / (e.timeStamp - d.at) > 0.64)
        ) {
          close();
        } else {
          sheet.style.removeProperty("transition");
          sheet.style.removeProperty("translate");
        }
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        e.currentTarget.parentElement?.style.removeProperty("transition");
        e.currentTarget.parentElement?.style.removeProperty("translate");
      }}
    >
      {title}
      <button aria-label={`Close ${title}`} onClick={close}>
        <BloomIcon name="close" />
      </button>
    </div>
  );
}

export function LookSheet({ close: onClose }: { close: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const close = useSheetDismiss(sheet, onClose);
  useDialogKeys(sheet, close);
  const overlay = useOverlayDismiss(close);
  return (
    <div className="dialog-overlay bloom-overlay" {...overlay}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Appearance"
        tabIndex={-1}
        ref={sheet}
        className="dialog bloom-sheet"
      >
        <SheetHandle title="Appearance" close={close} />
        <div className="bloom-scroll">
          <Appearance quick />
        </div>
        <div className="dialog-actions">
          <button
            className="btn-secondary"
            onClick={() =>
              updateAppearance({
                night: undefined,
                tone: undefined,
                font: undefined,
                size: undefined,
              })
            }
          >
            Reset defaults
          </button>
          <button className="btn-primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
