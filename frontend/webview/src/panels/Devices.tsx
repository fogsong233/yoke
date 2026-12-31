import { useState } from "react";
import type { ShareTarget } from "yoke-wire/protocol/shares";
import { t as uiText, useLocale } from "../i18n";
import type { FileRef } from "../chat/fileRef";
import { deviceLabel } from "../core/device-label";
import { useTransient } from "../core/navigation";
import { DeviceSurfaces, useAndroidDevices } from "../surface/DeviceSurfaces";
import { Icon } from "../ui/icons";
import { DeviceLoad } from "../usage/DeviceLoad";
import { FileIcon } from "./Icon";
import { FileExplorer } from "./PreviewPanes";
import type { CodeQuote } from "./FilesPanel";
import type { StudioProps } from "../studio/types";

export function Devices({
  app,
  deviceId,
  selectDevice,
  openChat,
}: {
  app: StudioProps;
  deviceId?: string;
  selectDevice: (id: string) => void;
  openChat: (id: string) => void;
}) {
  const {
    server,
    controllers: { session, tree, composer, inspector, notify: onNotify },
  } = app;
  const { hosts, connected } = server;
  const { activeWs: workspace, activeProject, openWorkspace: onConversation } = session;
  const worker =
    activeProject && workspace?.archivedAt == null
      ? { name: activeProject.name, devices: tree.workerTargets.devices }
      : undefined;
  const chats = tree.deviceChats;
  const onStart = inspector.openDeviceConversation;
  const onSearch =
    inspector.searchable && !inspector.taskSearch ? inspector.searchFromDevices : undefined;
  const onAsk =
    workspace && workspace.archivedAt == null
      ? (quote: CodeQuote) => {
          openChat(workspace.id);
          composer.askAbout(quote);
        }
      : undefined;
  useLocale();
  const [choice, setChoice] = useState<ShareTarget>();
  const phones = useAndroidDevices();
  const [file, setFile] = useState<FileRef>({ path: "." });
  const back = () => setChoice(undefined);
  useTransient(back, !!choice);
  if (choice) {
    const host = hosts.find((h) => h.id === choice.device);
    const share =
      connected && host?.connected
        ? host.shares?.find((s) => s.id === choice.share && s.version === choice.version)
        : undefined;
    const name =
      host && share
        ? `${deviceLabel(host, hosts)} · ${deviceLabel(share, host.shares ?? [])}`
        : undefined;
    return (
      <>
        <div className="yoke-device-path">
          <button className="yoke-dock-button" data-yoke-device-back="" onClick={back}>
            {uiText("devices")}
          </button>
          <bdi title={name}>{name}</bdi>
        </div>
        {name ? (
          <FileExplorer
            owner={choice}
            hostId={choice.device}
            target={file}
            onOpen={setFile}
            onAsk={onAsk && ((quote) => onAsk({ ...quote, source: name }))}
            onNotify={onNotify}
          />
        ) : (
          <p className="file-note file-error" role="alert">
            {uiText("sharedFolderUnavailableSelectAnOnlineDevice")}
          </p>
        )}
      </>
    );
  }
  return (
    <div className="yoke-dock-list">
      {onSearch && (
        <button className="yoke-device-row yoke-device-search" onClick={onSearch}>
          <Icon name="search" size={14} />
          {uiText("searchAcrossDevices")}
        </button>
      )}
      <DeviceSurfaces
        outsideHosts={hosts}
        empty={!hosts.length && <p className="file-note">{uiText("noDevicesFound")}</p>}
      />
      <div className="device-list">
        {hosts.map((host) => (
          <button
            type="button"
            key={host.id}
            aria-pressed={host.id === deviceId}
            className="yoke-device-row"
            onClick={() => selectDevice(host.id)}
          >
            <Icon name="hosts" size={14} />
            <bdi>{deviceLabel(host, hosts)}</bdi>
            <span>{host.connected && connected ? uiText("online2") : uiText("offline4")}</span>
          </button>
        ))}
      </div>
      <DeviceLoad server={server} deviceId={deviceId} />
      {hosts
        .filter((h) => h.id === deviceId)
        .map((host) => {
          const name = deviceLabel(host, hosts);
          const online = connected && host.connected;
          const conversations = chats.filter((chat) => chat.hostId === host.id);
          return (
            <section key={host.id} className="yoke-device-section" aria-label={name}>
              <DeviceSurfaces
                hostId={host.id}
                workspaceId={
                  workspace?.hostId === host.id && !workspace.archivedAt ? workspace.id : undefined
                }
              />
              {online && host.taskChat && (
                <div className="yoke-device-actions">
                  <button
                    className="yoke-dock-button"
                    aria-label={uiText("newChatOnParameter", { arg1: name })}
                    onClick={() => onStart(host.id, false)}
                  >
                    {uiText("newChat")}
                  </button>
                  {worker?.devices.some((device) => device.id === host.id) && (
                    <button
                      className="yoke-dock-button"
                      aria-label={uiText("newWorkerOnParameter", { arg1: name })}
                      onClick={() => onStart(host.id, true)}
                    >
                      {uiText("newWorker2") + " "}
                      {worker.name}
                    </button>
                  )}
                </div>
              )}
              {conversations.length > 0 && (
                <details>
                  <summary>
                    {uiText("otherChats")} ({conversations.length})
                  </summary>
                  {conversations.map((chat) => (
                    <button
                      key={chat.id}
                      className="yoke-device-row"
                      onClick={() => onConversation(chat.id)}
                    >
                      <bdi>{chat.name}</bdi>
                      {chat.project && <span>{chat.project}</span>}
                    </button>
                  ))}
                </details>
              )}
              {online &&
                host.shares?.map((share) => (
                  <button
                    key={share.id}
                    className="yoke-device-row"
                    aria-label={uiText("parameterReadOnly", {
                      arg1: deviceLabel(share, host.shares ?? []),
                    })}
                    onClick={() => {
                      setFile({ path: "." });
                      setChoice({ device: host.id, share: share.id, version: share.version });
                    }}
                  >
                    <FileIcon name={share.label} dir />
                    <bdi>{deviceLabel(share, host.shares ?? [])}</bdi>
                    <span>{uiText("readOnly")}</span>
                  </button>
                ))}
              {online && !phones.has(host.id) && !host.shares && (
                <p className="file-note">{uiText("updateThisDeviceToShareFolders")}</p>
              )}
              {online && !phones.has(host.id) && host.shares?.length === 0 && (
                <p className="file-note">
                  {uiText("noFoldersSharedAddAReadOnly") + " "}
                  <code>node.shares</code>
                  {" " + uiText("inThisDeviceS") + " "}
                  <code>config.toml</code>.
                </p>
              )}
            </section>
          );
        })}
    </div>
  );
}
