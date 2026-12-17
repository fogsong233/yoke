import { Icon } from "../panels/Icon";
import { useRef, type ReactNode } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import { SheetHandle, useSheetDismiss } from "../ui/Sheet";
import { ThemeIcon } from "../ui/widgets";
import "./start-page.css";

export function StartDialog({
  children,
  onClose,
  expressive,
}: {
  children: ReactNode;
  onClose: () => void;
  expressive?: boolean;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const close = useSheetDismiss(sheet, onClose, expressive ?? false);
  useDialogKeys(expressive ? sheet : cancel, close);
  const overlay = useOverlayDismiss(close);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        className={expressive ? "dialog start-dialog ui-sheet" : "dialog start-dialog"}
        role="dialog"
        aria-label="Start"
        aria-modal="true"
        tabIndex={expressive ? -1 : undefined}
        ref={sheet}
      >
        {expressive && <SheetHandle title="Create" close={close} />}
        {children}
        {!expressive && (
          <div className="dialog-actions">
            <button type="button" className="btn-secondary" ref={cancel} onClick={onClose}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function StartPage({
  onTask,
  onProject,
  disabled,
  expressive,
}: {
  expressive?: boolean;
  onTask: () => void;
  onProject: () => void;
  disabled: boolean;
}) {
  return (
    <div className="start-page">
      <button type="button" className="start-entry" disabled={disabled} onClick={onTask}>
        <span className="start-head">
          <span className="start-icon">
            {expressive ? <ThemeIcon name="conversation" /> : <Icon name="plus" />}
          </span>
          <span className="start-label">New conversation</span>
        </span>
        <span className="start-desc">
          Start a temporary task with your Agents. No folder required.
        </span>
      </button>
      <button type="button" className="start-entry" disabled={disabled} onClick={onProject}>
        <span className="start-head">
          <span className="start-icon">
            {expressive ? <ThemeIcon name="project" /> : <Icon name="board" />}
          </span>
          <span className="start-label">New project</span>
        </span>
        <span className="start-desc">
          Work with a Leader. Either of you can create Worker tasks.
        </span>
      </button>
    </div>
  );
}
