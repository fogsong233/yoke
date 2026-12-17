import { Icon } from "../panels/Icon";
import { useRef, type ReactNode } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";
import "./start-page.css";

export function StartDialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogKeys(cancel, onClose);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div className="dialog start-dialog" role="dialog" aria-label="Start" aria-modal="true">
        {children}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" ref={cancel} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function StartPage({
  onTask,
  onProject,
  disabled,
}: {
  onTask: () => void;
  onProject: () => void;
  disabled: boolean;
}) {
  return (
    <div className="start-page">
      <button type="button" className="start-entry" disabled={disabled} onClick={onTask}>
        <span className="start-head">
          <span className="start-icon">
            <Icon name="plus" />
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
            <Icon name="board" />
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
