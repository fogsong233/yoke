import { deviceLabel } from "../core/device-label";
import { useRef } from "react";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { DeviceSurfaces, useAndroidDevices } from "../surface/DeviceSurfaces";
import "./device-picker.css";

export type DeviceActions = {
  current?: string;
  workspaceId?: string;
  chats: readonly { id: string; name: string; hostId: string; project: string }[];
  worker?: { project: string; devices: readonly { id: string }[] };
  open: (id: string) => void;
  start: (device: string, worker: boolean) => void;
  search?: () => void;
};

export function DevicePicker({
  hosts,
  onClose,
  onSelect,
  actions,
}: {
  hosts: readonly {
    id: string;
    label: string;
    connected: boolean;
    taskChat?: boolean;
    shares?: readonly { id: string; label: string; version: string }[];
  }[];
  actions?: DeviceActions;
  onClose: () => void;
  onSelect: (hostId: string, shareId: string, version: string) => void;
}) {
  const titleRef = useRef<HTMLDivElement>(null);
  const phones = useAndroidDevices();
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
        {actions?.search && (
          <button type="button" className="device-search btn-secondary" onClick={actions.search}>
            Search across devices
          </button>
        )}
        <DeviceSurfaces
          outsideHosts={hosts}
          empty={hosts.length === 0 && <p className="dialog-body">No devices found.</p>}
        />
        {hosts.map((host) => {
          const name = deviceLabel(host, hosts);
          const chats = actions?.chats.filter((w) => w.hostId === host.id);
          const worker = actions?.worker;
          return (
            <section className="device" aria-label={name} key={host.id}>
              <div className="device-heading">
                <span className="device-name">{name}</span>
                {actions?.current === host.id && (
                  <span className="device-current">Current chat</span>
                )}
                {host.connected && <span className="device-online">Online</span>}
              </div>
              <DeviceSurfaces
                hostId={host.id}
                workspaceId={actions?.current === host.id ? actions.workspaceId : undefined}
              />
              {actions && host.connected && host.taskChat && (
                <div className="device-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label={`New chat on ${name}`}
                    onClick={() => actions.start(host.id, false)}
                  >
                    New chat
                  </button>
                  {worker?.devices.some((h) => h.id === host.id) && (
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={`New worker on ${name}`}
                      onClick={() => actions.start(host.id, true)}
                    >
                      New worker · {worker.project}
                    </button>
                  )}
                </div>
              )}
              {actions && !!chats?.length && (
                <details className="device-chats">
                  <summary>Other chats ({chats.length})</summary>
                  {chats.map((chat) => (
                    <button
                      key={chat.id}
                      type="button"
                      className="device-share"
                      onClick={() => actions.open(chat.id)}
                    >
                      <span className="device-share-name">{chat.name}</span>
                      {chat.project && <span className="device-chat-project">{chat.project}</span>}
                    </button>
                  ))}
                </details>
              )}
              {!host.connected ? (
                <p className="device-note">This device is offline.</p>
              ) : phones.has(host.id) && !host.shares?.length ? null : !host.shares ? (
                <p className="device-note">Update this device to share folders.</p>
              ) : host.shares.length === 0 ? (
                <>
                  <p className="device-note">No folders shared on this device yet.</p>
                  {actions && (
                    <p className="device-note">
                      Add a read-only folder under <code>node.shares</code> in this device’s{" "}
                      <code>config.toml</code>.
                    </p>
                  )}
                </>
              ) : (
                <div className="device-shares">
                  {host.shares.map((share) => (
                    <button
                      key={share.id}
                      type="button"
                      className="device-share"
                      onClick={() => onSelect(host.id, share.id, share.version)}
                    >
                      <span className="device-share-name">
                        {deviceLabel(share, host.shares ?? [])}
                      </span>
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
