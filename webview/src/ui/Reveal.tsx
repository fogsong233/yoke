import { expressiveLayout } from "../appearance";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function Reveal({
  open,
  className,
  children,
}: {
  open: boolean;
  className: string;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(open);
  const node = useRef<HTMLDivElement>(null);
  const previous = useRef(open);
  const running = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const box = node.current;
    if (!box || previous.current === open) return;
    previous.current = open;
    if (open) setVisible(true);
    const old = running.current;
    const start = old ? box.getBoundingClientRect().height : undefined;
    const opacity = old ? getComputedStyle(box).opacity : undefined;
    old?.cancel();
    if (
      !box.animate ||
      !expressiveLayout() ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      setVisible(open);
      return;
    }
    const full = box.getBoundingClientRect().height;
    const animation = box.animate(
      [
        {
          height: (start ?? (open ? 0 : full)) + "px",
          opacity: opacity ?? (open ? 0 : 1),
          overflow: "clip",
        },
        { height: (open ? full : 0) + "px", opacity: open ? 1 : 0, overflow: "clip" },
      ],
      {
        duration: open ? 320 : 210,
        easing: open ? "cubic-bezier(.18,.8,.2,1)" : "cubic-bezier(.4,0,.6,1)",
      },
    );
    running.current = animation;
    animation.onfinish = () => {
      if (running.current !== animation) return;
      running.current = undefined;
      if (!open) setVisible(false);
    };
  }, [open]);
  useLayoutEffect(() => () => running.current?.cancel(), []);
  return open || visible ? (
    <div className={className} ref={node} inert={!open}>
      {children}
    </div>
  ) : null;
}
