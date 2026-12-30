import { t as uiText, useLocale } from "../i18n";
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
  useLocale();
  const titleRef = useRef<HTMLDivElement>(null);
  const phones = useAndroidDevices();
  useDialogKeys(titleRef, onClose);
  const overlay = useOverlayDismiss(onClose);
  return (
    <div className="dialog-overlay" {...overlay}>
      <div
        role="dialog"
        aria-label={uiText("devices")}
        aria-modal="true"
        className="dialog dialog-device-picker"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-title" ref={titleRef} tabIndex={-1}>
          {uiText("devices")}
        </div>
        {actions?.search && (
          <button type="button" className="device-search btn-secondary" onClick={actions.search}>
            {uiText("searchAcrossDevices")}
          </button>
        )}
        <DeviceSurfaces
          outsideHosts={hosts}
          empty={hosts.length === 0 && <p className="dialog-body">{uiText("noDevicesFound")}</p>}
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
                  <span className="device-current">{uiText("currentChat")}</span>
                )}
                {host.connected && <span className="device-online">{uiText("online2")}</span>}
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
                    aria-label={uiText("newChatOnParameter", { arg1: name })}
                    onClick={() => actions.start(host.id, false)}
                  >
                    {uiText("newChat")}
                  </button>
                  {worker?.devices.some((h) => h.id === host.id) && (
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={uiText("newWorkerOnParameter", { arg1: name })}
                      onClick={() => actions.start(host.id, true)}
                    >
                      {uiText("newWorker2") + " "}
                      {worker.project}
                    </button>
                  )}
                </div>
              )}
              {actions && !!chats?.length && (
                <details className="device-chats">
                  <summary>
                    {uiText("otherChats")}
                    {chats.length})
                  </summary>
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
                <p className="device-note">{uiText("thisDeviceIsOffline")}</p>
              ) : phones.has(host.id) && !host.shares?.length ? null : !host.shares ? (
                <p className="device-note">{uiText("updateThisDeviceToShareFolders")}</p>
              ) : host.shares.length === 0 ? (
                <>
                  <p className="device-note">{uiText("noFoldersSharedOnThisDeviceYet")}</p>
                  {actions && (
                    <p className="device-note">
                      {uiText("addAReadOnlyFolderUnder") + " "}
                      <code>node.shares</code>
                      {" " + uiText("inThisDeviceS")} <code>config.toml</code>.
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
                      <span className="device-share-note">{uiText("readOnly")}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("close")}
          </button>
        </div>
      </div>
    </div>
  );
}
