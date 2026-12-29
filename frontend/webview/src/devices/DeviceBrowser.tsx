import { deviceLabel } from "../core/device-label";
import { useRef, useState } from "react";
import type { ShareTarget } from "agent-team-wire/protocol/shares";
import { useTransient } from "../core/navigation";
import type { HostInfo } from "../state/useServer";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { DevicePicker, type DeviceActions } from "./DevicePicker";
import { FilesPanel, type CodeQuote } from "../panels/FilesPanel";

export function DeviceBrowser({
  hosts,
  connected,
  initial,
  actions,
  onQuote,
  onClose,
}: {
  hosts: HostInfo[];
  connected: boolean;
  initial?: { target: ShareTarget; path: string };
  actions?: DeviceActions;
  onQuote?: (quote: CodeQuote) => void;
  onClose: () => void;
}) {
  const [choice, choose] = useState<ShareTarget | undefined>(initial?.target);
  const back = initial ? onClose : () => choose(undefined);
  useTransient(back, !!choice);
  if (!choice)
    return (
      <DevicePicker
        actions={actions}
        hosts={connected ? hosts : hosts.map((h) => ({ ...h, connected: false }))}
        onClose={onClose}
        onSelect={(device, share, version) => choose({ device, share, version })}
      />
    );
  const host = hosts.find((h) => h.id === choice.device);
  const folder =
    connected && host?.connected
      ? host.shares?.find((s) => s.id === choice.share && s.version === choice.version)
      : undefined;
  return (
    <SelectedDirectory
      target={choice}
      initialPath={initial?.path}
      onQuote={onQuote}
      name={
        folder && host
          ? deviceLabel(host, hosts) + " · " + deviceLabel(folder, host.shares ?? [])
          : undefined
      }
      back={back}
      onClose={onClose}
    />
  );
}

function SelectedDirectory({
  target,
  initialPath,
  name,
  onQuote,
  back,
  onClose,
}: {
  target: ShareTarget;
  initialPath?: string;
  name?: string;
  onQuote?: (quote: CodeQuote) => void;
  back: () => void;
  onClose: () => void;
}) {
  const focus = useRef<HTMLButtonElement>(null);
  useDialogKeys(focus, back);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        className="dialog dialog-device-files"
        role="dialog"
        aria-label="Shared files"
        aria-modal="true"
      >
        <div className="device-files-heading">
          <button className="btn-secondary" ref={focus} onClick={back}>
            {initialPath ? "Results" : "Devices"}
          </button>
          <strong title={name}>{name}</strong>
          <button className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
        {name ? (
          <FilesPanel
            device={target}
            initialPath={initialPath}
            onAsk={
              onQuote &&
              ((quote) => {
                onClose();
                onQuote({ ...quote, source: name });
              })
            }
          />
        ) : (
          <p role="alert" className="file-note">
            Shared folder unavailable. Select an online device to try again.
          </p>
        )}
      </div>
    </div>
  );
}
