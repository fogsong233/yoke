import { deviceLabel } from "../core/device-label";
import { useRef } from "react";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import "./device-picker.css";

export function DevicePicker({
  hosts,
  onClose,
  onSelect,
}: {
  hosts: readonly {
    id: string;
    label: string;
    connected: boolean;
    shares?: readonly { id: string; label: string; version: string }[];
  }[];
  onClose: () => void;
  onSelect: (hostId: string, shareId: string, version: string) => void;
}) {
  const titleRef = useRef<HTMLDivElement>(null);
  useDialogKeys(titleRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        role="dialog"
        aria-label="Devices"
        aria-modal="true"
        className="dialog dialog-device-picker"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-title" ref={titleRef} tabIndex={-1}>
          Devices
        </div>
        {hosts.length === 0 && <p className="dialog-body">No devices found.</p>}
        {hosts.map((host) => {
          const name = deviceLabel(host, hosts);
          return (
            <section className="device" key={host.id}>
              <div className="device-name">{name}</div>
              {!host.connected ? (
                <p className="device-note">This device is offline.</p>
              ) : !host.shares ? (
                <p className="device-note">Update this device to share folders.</p>
              ) : host.shares.length === 0 ? (
                <p className="device-note">No folders shared on this device yet.</p>
              ) : (
                <div className="device-shares">
                  {host.shares.map((share) => (
                    <button
                      key={share.id}
                      type="button"
                      className="device-share"
                      onClick={() => onSelect(host.id, share.id, share.version)}
                    >
                      <span className="device-share-name">{share.label}</span>
                      <span className="device-share-note">read-only</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
