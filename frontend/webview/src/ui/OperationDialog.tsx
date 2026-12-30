import { t as uiText, useLocale } from "../i18n";
import { useId, type RefObject, type ReactNode } from "react";
import { useTransient } from "../core/navigation";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { Icon } from "./icons";

export function OperationDialog({
  title,
  focus,
  onClose,
  transient = false,
  className = "",
  children,
}: {
  title: string;
  focus: RefObject<HTMLElement | null>;
  onClose: () => void;
  transient?: boolean;
  className?: string;
  children: ReactNode;
}) {
  useLocale();
  const label = useId();
  const overlay = useOverlayDismiss(onClose);
  useDialogKeys(focus, onClose);
  useTransient(onClose, transient);
  return (
    <div className="dialog-overlay" {...overlay}>
      <section
        className={`dialog yoke-operation-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={label}
      >
        <header className="yoke-dialog-heading">
          <h2 id={label}>{title}</h2>
          <button
            type="button"
            className="yoke-mini-button"
            aria-label={uiText("closeParameter", { arg1: title })}
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
