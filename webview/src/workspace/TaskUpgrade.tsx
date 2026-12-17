import { useRef } from "react";
import { useDialogKeys, useOverlayDismiss } from "./dialogs";

export function UpgradeTaskDialog({
  currentName,
  onUpgrade,
  onClose,
}: {
  currentName: string;
  onUpgrade: (name: string) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useDialogKeys(inputRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Upgrade to project"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onUpgrade(inputRef.current?.value.trim() || currentName);
        }}
      >
        <div className="dialog-title">Upgrade to project</div>
        <p className="dialog-body">
          This conversation becomes the project leader. New workers can use the shared board and
          notes. Your chat history and file permissions stay private.
        </p>
        <label className="dialog-field">
          <span>Project name</span>
          <input ref={inputRef} defaultValue={currentName} maxLength={160} autoFocus />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary">
            Upgrade
          </button>
        </div>
      </form>
    </div>
  );
}
