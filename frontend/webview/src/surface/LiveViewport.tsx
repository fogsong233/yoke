import { t as uiText, useLocale } from "../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { Icon, type IconName } from "../ui/icons";
import { canHandBackToAI } from "./control";
import { SurfaceTools } from "./SurfaceTools";
import { useSurfaceZoom } from "./useSurfaceZoom";
import { SurfaceCanvas } from "./SurfaceCanvas";
import { AgentControl, AddressBar } from "./AgentControl";
import type { SurfaceTransport } from "./transport";
import type { SurfaceHumanInput, SurfaceInfo, SurfaceRouteTier } from "./types";
import { useLiveSurface } from "./useLiveSurface";
import type { SurfaceQuality } from "yoke-wire/protocol/surface";
import "./live-viewport.css";

const tiers: Record<SurfaceRouteTier, string> = {
  get direct() {
    return uiText("direct");
  },
  get relay() {
    return uiText("turnRelay");
  },
  get server() {
    return uiText("snapshot");
  },
};

const navigationLabels = {
  get back() {
    return uiText("back");
  },
  get forward() {
    return uiText("forward");
  },
  get home() {
    return uiText("home");
  },
  get recents() {
    return uiText("recentApps");
  },
  get reload() {
    return uiText("reload");
  },
};

type Navigation = Extract<SurfaceHumanInput, { type: "nav" }>["action"];

const navigationIcons: Record<Navigation, IconName> = {
  back: "arrowLeft",
  forward: "arrowRight",
  home: "home",
  recents: "recents",
  reload: "refresh",
};

const captureLabels = {
  get idle() {
    return uiText("onDemandSharing");
  },
  get requesting() {
    return uiText("waitingForPhoneApproval");
  },
  get active() {
    return uiText("sharing");
  },
};

export interface LiveViewportProps {
  surface: SurfaceInfo;
  transport: SurfaceTransport;
  workspaceId?: string;
  canControl?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function LiveViewport({
  surface,
  transport,
  workspaceId,
  canControl = false,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
}: LiveViewportProps) {
  useLocale();
  const [inlineOpen, setInlineOpen] = useState(defaultOpen);
  const [zoom, setZoom] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [muted, setMuted] = useState(true);
  const [quality, setQuality] = useState<SurfaceQuality>("auto");
  const [toolsOpen, setToolsOpen] = useState(true);
  const open = controlledOpen ?? inlineOpen;
  const enlarged = open && zoom;
  const dialog = useRef<HTMLDialogElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const id = useId();
  const live = useLiveSurface(surface, transport, open, canControl, workspaceId);
  const info = live.surface;
  const android = info.kind === "android";
  const ready = !info.projection || info.projection === "active";
  const leaseId = ready ? live.ownedLeaseId : undefined;
  const hasAudio = Boolean(live.media?.hasAudio);
  useEffect(() => {
    if (!open || !hasAudio) setMuted(true);
  }, [open, hasAudio]);
  const [draft, setDraft] = useState<{ leaseId: string; text: string }>();
  const text = draft && draft.leaseId === leaseId ? draft.text : "";
  useEffect(() => {
    if (!leaseId) setDraft(undefined);
  }, [leaseId]);
  const mode =
    live.mode === "human"
      ? leaseId
        ? uiText("manualControl")
        : uiText("controlledByAnotherUser")
      : live.mode === "ai"
        ? uiText("aiControl")
        : uiText("viewOnly");
  const network = live.lan
    ? uiText("remoteLan")
    : live.tier
      ? tiers[live.tier]
      : live.offline
        ? uiText("disconnected")
        : uiText("connecting");
  const controlAvailable = ready && canControl && !!live.tier && info.available;
  const projectionBlocked =
    info.approval?.kind === "projection" && info.approval.status === "notifications_blocked";
  const controlBlocked =
    info.approval?.kind === "control" && info.approval.status === "notifications_blocked";
  const placeholder = !info.available
    ? uiText("screenUnavailable")
    : live.offline
      ? uiText("waitingForTheDeviceToReconnect")
      : projectionBlocked
        ? uiText("openYokeOnPhoneToApprove")
        : !live.tier
          ? uiText("connectingToTheDevice")
          : info.projection === "requesting"
            ? uiText("approveScreenSharingOnThePhoneYou")
            : info.projection === "idle"
              ? uiText("closeAndReopenThePreviewToRequest")
              : android && !info.projection && live.tier === "server"
                ? uiText("approveScreenSharingOnThePhoneRefresh")
                : uiText("waitingForAFrame");
  const status = controlBlocked
    ? uiText("openYokeOnPhoneToApprove")
    : live.pending
      ? {
          takeover: android
            ? uiText("waitingForPhoneApprovalToTakeControl")
            : uiText("waitingForDeviceApprovalToTakeControl"),
          release: uiText("releasingManualControl"),
          handoff:
            live.local && android
              ? uiText("waitingForApprovalForLocalAiControl")
              : android
                ? uiText("waitingForApprovalForAiControl")
                : uiText("returningControl"),
          stop: uiText("revokingControl"),
        }[live.pending]
      : live.waitingForControlState
        ? uiText("checkingControlStatus")
        : leaseId &&
            ((live.media?.hasVideo && !live.media.ready) ||
              (!live.media?.hasVideo && live.frame?.coordinatesReady === false))
          ? uiText("waitingForLayoutConfirmation")
          : leaseId && live.local && android
            ? uiText("givingControlToAiAuthorizesTheLocal")
            : undefined;
  const navigation: Navigation[] =
    info.kind === "android" ? ["back", "home", "recents"] : ["back", "forward", "reload"];

  useEffect(() => {
    if (!open) {
      setZoom(false);
      setKeyboard(false);
    }
    if (!enlarged) {
      if (returnFocus.current) {
        returnFocus.current = false;
        zoomButton.current?.focus();
      }
      return;
    }
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, [enlarged, open]);

  function setOpen(next: boolean) {
    setInlineOpen(next);
    onOpenChange?.(next);
  }

  function restore() {
    returnFocus.current = true;
    setZoom(false);
  }

  const canReturn = canHandBackToAI(info, workspaceId, live.local);
  const display = live.media?.hasVideo && live.media.ready ? live.media : live.frame?.meta;
  const view = useSurfaceZoom(
    open && display ? info : undefined,
    leaseId,
    enlarged,
    quality,
    (viewport) => {
      if (info.viewport) live.setViewport(viewport);
    },
    live.lan,
  );
  const toggleLabel = open
    ? uiText("closePreview")
    : android
      ? uiText("viewScreen")
      : uiText("openPreview");
  const surfaceIcon = android ? "screen" : info.kind === "browser" ? "globe" : "device";

  const toggle = (
    <button
      type="button"
      className="live-viewport-toggle"
      aria-expanded={open}
      aria-controls={id}
      title={toggleLabel}
      aria-label={toggleLabel}
      onClick={() => setOpen(!open)}
    >
      {!open && toggleLabel}
      <Icon name={open ? "close" : "chevronDown"} size={14} />
    </button>
  );
  const heading = (
    <header className="live-viewport-heading">
      <div className="live-viewport-name">
        <Icon name={surfaceIcon} size={14} />
        <strong id={`${id}-title`} title={info.title}>
          {android && !open ? captureLabels[info.projection ?? "idle"] : info.title}
        </strong>
      </div>

      {toggle}
    </header>
  );
  const content = (
    <>
      {status && (
        <div className="live-viewport-hint" role="status">
          {status}
        </div>
      )}
      {(live.error || live.snapshotError) && (
        <div className="live-viewport-error" role="alert">
          {live.error || live.snapshotError}
        </div>
      )}
      <div className="live-viewport-stage" data-tool={view.tool}>
        <SurfaceCanvas
          size={{ width: Math.max(1, info.width), height: Math.max(1, info.height) }}
          title={info.title}
          canvasRef={view.canvas}
          inspect={view.tool === "inspect" ? view.setPixel : undefined}
          leaseId={view.tool === "input" ? leaseId : undefined}
          liveDrag={Boolean(info.liveDrag)}
          frame={live.frame}
          media={live.media}
          muted={muted}
          overlay={live.mode === "ai" ? live.overlay : undefined}
          sendInput={live.sendInput}
          imageLoaded={live.imageLoaded}
          videoReady={live.videoReady}
          placeholder={placeholder}
        />
        {view.tool === "inspect" && view.pixel && (
          <output className="live-viewport-point">
            {uiText("surfacePoint", { arg1: view.pixel.x, arg2: view.pixel.y })}
          </output>
        )}
      </div>
      {live.mode === "ai" && live.overlay?.overlay.label && (
        <span className="live-viewport-caption" role="status">
          {live.overlay.overlay.label}
        </span>
      )}

      {toolsOpen && leaseId && keyboard && (
        <div className="live-viewport-inputs">
          {info.kind === "browser" && (
            <AddressBar
              key={leaseId}
              navigate={(url) => !!live.sendInput({ type: "navigate", url }, leaseId)}
            />
          )}

          <form
            className="live-viewport-text"
            onSubmit={(event) => {
              event.preventDefault();
              if (text && live.sendInput({ type: "text", text }, leaseId)) setDraft(undefined);
            }}
          >
            <Icon name="keyboard" size={15} />
            <input
              type="text"
              aria-label={uiText("remoteText")}
              placeholder={uiText("typeOnTheDevice")}
              maxLength={16_384}
              value={text}
              onChange={(event) => setDraft({ leaseId, text: event.target.value })}
            />
            <button type="submit" disabled={!text}>
              {uiText("send")}
            </button>
          </form>
        </div>
      )}
      <button
        type="button"
        className="live-viewport-tools-toggle"
        aria-expanded={toolsOpen}
        aria-label={uiText(toolsOpen ? "remoteCollapseToolbar" : "remoteExpandToolbar")}
        onClick={() => setToolsOpen(!toolsOpen)}
      >
        <Icon name={toolsOpen ? "chevronDown" : "more"} size={14} />
      </button>
      {toolsOpen && (
        <footer className="live-viewport-footer">
          <div className="live-viewport-status">
            <span>
              {network}
              {live.stats &&
                ` · ${uiText("remoteNetworkStats", {
                  arg1: live.stats.rttMs,
                  arg2: live.stats.fps,
                })}`}
            </span>
            <span role="status" className="live-viewport-mode" data-mode={live.mode}>
              <Icon name={leaseId ? "mouse" : live.mode === "ai" ? "agent" : "lock"} size={14} />
              {info.projection && !ready && live.mode !== "ai"
                ? captureLabels[info.projection]
                : mode}
            </span>
            {live.secondsLeft !== undefined && (
              <span role="timer" aria-label={uiText("timeRemaining")}>
                {live.secondsLeft}
                {uiText("s")}
              </span>
            )}
          </div>
          {canControl && (
            <div className="live-viewport-tools" role="group" aria-label={uiText("screenControls")}>
              {leaseId ? (
                info.agentControl && !live.local ? null : (
                  <button
                    type="button"
                    className="live-viewport-takeover"
                    onClick={live.handBack}
                    disabled={!!live.pending}
                  >
                    <Icon name={canReturn ? "arrowRight" : "mouse"} size={14} />
                    {canReturn ? uiText("returnToAi") : uiText("releaseControl")}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="live-viewport-takeover"
                  onClick={live.takeOver}
                  disabled={!controlAvailable || !live.takeoverAllowed}
                >
                  <Icon name="mouse" size={14} />
                  {uiText("takeControl")}
                </button>
              )}
              <button
                type="button"
                className="live-viewport-stop"
                aria-label={uiText("revokeControlNow")}
                title={uiText("revokeControlNow")}
                onClick={live.stop}
                disabled={!live.connected || !info.available}
              >
                <Icon name="stop" size={13} />
              </button>
            </div>
          )}

          {info.agentControl && !live.local && canControl && (
            <AgentControl
              surface={info}
              release={leaseId}
              ready={
                ready &&
                !!live.connected &&
                !!live.tier &&
                !live.pending &&
                !live.waitingForControlState
              }
            />
          )}
          {leaseId && (
            <>
              <div
                className="live-viewport-tools"
                role="group"
                aria-label={uiText("remoteNavigation")}
              >
                {navigation.map((action) => (
                  <button
                    type="button"
                    key={action}
                    aria-label={navigationLabels[action]}
                    title={navigationLabels[action]}
                    onClick={() => live.sendInput({ type: "nav", action }, leaseId)}
                  >
                    <Icon name={navigationIcons[action]} size={14} />
                  </button>
                ))}
              </div>

              <button
                type="button"
                title={uiText("remoteText")}
                aria-pressed={keyboard}
                onClick={() => setKeyboard(!keyboard)}
              >
                <Icon name="keyboard" />
              </button>
            </>
          )}
          <SurfaceTools
            view={view}
            ready={!!display}
            title={info.title}
            size={display}
            quality={info.viewport ? quality : undefined}
            changeQuality={setQuality}
          >
            {hasAudio && (
              <button
                type="button"
                aria-label={muted ? uiText("unmute") : uiText("mute")}
                aria-pressed={!muted}
                title={muted ? uiText("unmute") : uiText("mute")}
                onClick={() => setMuted((current) => !current)}
              >
                <Icon name={muted ? "volumeOff" : "volumeOn"} />
              </button>
            )}
            {live.tier === "server" && info.available && (
              <button
                type="button"
                aria-label={uiText("getSnapshot")}
                title={uiText("refreshSnapshot")}
                disabled={!ready}
                onClick={live.requestSnapshot}
              >
                <Icon name="refresh" />
              </button>
            )}
            {enlarged ? (
              <button
                type="button"
                aria-label={uiText("exitZoom")}
                title={uiText("exitZoom")}
                onClick={restore}
              >
                <Icon name="restore" />
              </button>
            ) : (
              <button
                type="button"
                aria-label={uiText("zoom")}
                title={uiText("zoom")}
                aria-haspopup="dialog"
                ref={zoomButton}
                onClick={() => setZoom(true)}
              >
                <Icon name="maximize" />
              </button>
            )}

            {!enlarged && toggle}
          </SurfaceTools>
        </footer>
      )}
    </>
  );
  return (
    <section
      className="live-viewport"
      aria-label={uiText("liveViewport")}
      data-open={open || undefined}
    >
      {!open && heading}
      <div className="live-viewport-preview" id={id} hidden={!open}>
        {open &&
          (enlarged ? (
            <dialog
              className="live-viewport-modal"
              role="dialog"
              aria-modal="true"
              aria-label={info.title}
              ref={dialog}
              onCancel={(event) => {
                event.preventDefault();
                restore();
              }}
            >
              <div className="live-viewport-body">{content}</div>
            </dialog>
          ) : (
            <div className="live-viewport-body">{content}</div>
          ))}
      </div>
    </section>
  );
}
