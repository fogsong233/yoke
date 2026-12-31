import { useContext, useState } from "react";
import type { ShareTarget } from "yoke-wire/protocol/shares";
import { t as uiText, useLocale } from "../i18n";
import type { FileRef } from "../chat/fileRef";
import { deviceLabel } from "../core/device-label";
import { useTransient } from "../core/navigation";
import { SurfaceContext } from "../surface/surface-context";
import type { SurfaceInfo } from "../surface/types";
import type { Content } from "../layout";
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
  open,
}: {
  app: StudioProps;
  deviceId?: string;
  selectDevice: (id: string) => void;
  openChat: (id: string) => void;
  open: (content: Content) => void;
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
  const { surfaces, standby = [] } = useContext(SurfaceContext);
  const [file, setFile] = useState<FileRef>({ path: "." });
  const back = () => setChoice(undefined);
  useTransient(back, !!choice);
  function openScreen(surface: SurfaceInfo) {
    open({ kind: "screen", hostId: surface.hostId, surfaceId: surface.id, title: surface.title });
  }
  function screenRow(surface: SurfaceInfo) {
    return (
      <button
        key={JSON.stringify([surface.hostId, surface.id])}
        className="yoke-device-row yoke-device-item"
        type="button"
        aria-label={uiText("liveScreenTitle", { title: surface.title })}
        onClick={() => openScreen(surface)}
      >
        <Icon
          name={
            surface.kind === "android" ? "screen" : surface.kind === "browser" ? "globe" : "device"
          }
          size={14}
        />
        <bdi>{surface.title}</bdi>
      </button>
    );
  }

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
      {!hosts.length && !surfaces.length && <p className="file-note">{uiText("noDevicesFound")}</p>}
      {surfaces
        .filter((surface) => !hosts.some((host) => host.id === surface.hostId))
        .map(screenRow)}
      <div className="device-list">
        {hosts.map((host) => {
          const name = deviceLabel(host, hosts);
          const online = connected && host.connected;
          const hostSurfaces = surfaces.filter((surface) => surface.hostId === host.id);
          const launchable = standby.filter((surface) => surface.hostId === host.id);
          const conversations = chats.filter((chat) => chat.hostId === host.id);
          const canStart = online && host.taskChat;
          const hasPhone = hostSurfaces.some((surface) => surface.kind === "android");
          return (
            <section key={host.id} className="yoke-device-section" aria-label={name}>
              <button
                type="button"
                aria-pressed={host.id === deviceId}
                className="yoke-device-row"
                onClick={() => selectDevice(host.id)}
              >
                <Icon name="hosts" size={14} />
                <bdi>{name}</bdi>
                <span>{online ? uiText("online2") : uiText("offline4")}</span>
              </button>
              {online && hostSurfaces.map(screenRow)}
              {online && (canStart || launchable.length > 0) && (
                <div className="yoke-device-actions">
                  {launchable.map((surface) => (
                    <button
                      key={surface.id}
                      type="button"
                      className="yoke-dock-button"
                      onClick={() => openScreen(surface)}
                    >
                      {uiText("startManagedBrowser", { title: surface.title })}
                    </button>
                  ))}
                  {canStart && (
                    <button
                      type="button"
                      className="yoke-dock-button"
                      aria-label={uiText("newChatOnParameter", { arg1: name })}
                      onClick={() => onStart(host.id, false)}
                    >
                      {uiText("newChat")}
                    </button>
                  )}
                  {canStart && worker?.devices.some((device) => device.id === host.id) && (
                    <button
                      type="button"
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
              {conversations.map((chat) => (
                <button
                  key={chat.id}
                  type="button"
                  className="yoke-device-row yoke-device-item"
                  onClick={() => onConversation(chat.id)}
                >
                  <Icon name="chat" size={14} />
                  <bdi>{chat.name}</bdi>
                  {chat.project && <span>{chat.project}</span>}
                </button>
              ))}
              {online &&
                host.shares?.map((share) => (
                  <button
                    key={share.id}
                    type="button"
                    className="yoke-device-row yoke-device-item"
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
              {online && !hasPhone && !host.shares && (
                <p className="file-note">{uiText("updateThisDeviceToShareFolders")}</p>
              )}
              {online && !hasPhone && host.shares?.length === 0 && (
                <p className="file-note">
                  {uiText("noFoldersSharedAddAReadOnly") + " "}
                  <code>node.shares</code>
                  {" " + uiText("inThisDeviceS") + " "}
                  <code>config.toml</code>.
                </p>
              )}
              {deviceId === host.id && <DeviceLoad server={server} deviceId={host.id} />}
            </section>
          );
        })}
      </div>
    </div>
  );
}
