import { createPortal } from "react-dom";
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { copyText } from "../chat/clipboard";
import { useLongPress } from "./useLongPress";

export const ExpressiveMessage = createContext(false);
export const CommandBody = createContext(false);

export function useHoldCopy(text: () => string, enabled: boolean) {
  const [feedback, setFeedback] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const press = useLongPress(() => {
    const value = text();
    if (!value) return;
    void copyText(value).then((ok) => {
      window.clearTimeout(timer.current);
      setFeedback(ok ? "Copied" : "Copy failed");
      timer.current = window.setTimeout(() => setFeedback(""), 1600);
    });
  }, enabled);
  return {
    bind: enabled ? { ...press, "data-hold-copy": "" } : {},
    notice:
      enabled && feedback
        ? createPortal(
            <span className="hold-feedback" role="status">
              {feedback}
            </span>,
            document.body,
          )
        : null,
  };
}

export function CommandSummary({
  text,
  children,
  enabled,
}: {
  text: string;
  children: ReactNode;
  enabled: boolean;
}) {
  const { bind, notice } = useHoldCopy(() => text, enabled);
  return (
    <div className="event-summary-line" {...bind}>
      {children}
      {notice}
    </div>
  );
}
