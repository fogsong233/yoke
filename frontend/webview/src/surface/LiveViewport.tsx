import { t as uiText, useLocale } from "../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { canHandBackToAI } from "./control";
import { SurfaceCanvas } from "./SurfaceCanvas";
import { AgentControl, AddressBar } from "./AgentControl";
import type { SurfaceTransport } from "./transport";
import type { SurfaceHumanInput, SurfaceInfo, SurfaceRouteTier } from "./types";
import { useLiveSurface } from "./useLiveSurface";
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

const icons = {
  phone: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 18h2",
  screen: "M3 4h18v13H3zM12 17v4M8 21h8",
  down: "m6 9 6 6 6-6",
  up: "m6 15 6-6 6 6",
  refresh: "M20 10a8 8 0 1 0-2 8M20 4v6h-6",
  zoom: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  restore: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  stop: "M5 5h14v14H5z",
  volumeOn: "M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13",
  volumeOff: "M11 5 6 9H3v6h3l5 4zM16 9l5 6M21 9l-5 6",
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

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
  const [muted, setMuted] = useState(true);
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
  const network = live.tier
    ? tiers[live.tier]
    : live.offline
      ? uiText("disconnected")
      : uiText("connecting");
  const controlAvailable = ready && canControl && !!live.tier && info.available;
  const placeholder = !info.available
    ? uiText("screenUnavailable")
    : live.offline
      ? uiText("waitingForTheDeviceToReconnect")
      : !live.tier
        ? uiText("connectingToTheDevice")
        : info.projection === "requesting"
          ? uiText("approveScreenSharingOnThePhoneYou")
          : info.projection === "idle"
            ? uiText("closeAndReopenThePreviewToRequest")
            : android && !info.projection && live.tier === "server"
              ? uiText("approveScreenSharingOnThePhoneRefresh")
              : uiText("waitingForAFrame");
  const status = live.pending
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
    if (!open) setZoom(false);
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

  const content = (
    <>
      <div className="live-viewport-bar">
        <div className="live-viewport-status">
          <span role="status" className="live-viewport-mode" data-mode={live.mode}>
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
          {info.available && (
            <span className="live-viewport-tier" data-tier={live.tier}>
              {network}
            </span>
          )}
        </div>
        <div className="live-viewport-tools" role="group" aria-label={uiText("screenControls")}>
          {canControl &&
            (leaseId ? (
              info.agentControl && !live.local ? null : (
                <button
                  type="button"
                  className="live-viewport-takeover"
                  onClick={live.handBack}
                  disabled={!!live.pending}
                >
                  {canHandBackToAI(info, workspaceId, live.local)
                    ? uiText("returnToAi")
                    : uiText("releaseControl")}
                </button>
              )
            ) : (
              <button
                type="button"
                className="live-viewport-takeover"
                onClick={live.takeOver}
                disabled={!controlAvailable || !live.takeoverAllowed}
              >
                {uiText("takeControl")}
              </button>
            ))}
          {hasAudio && (
            <button
              className="live-viewport-audio"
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
              className="live-viewport-refresh"
              type="button"
              aria-label={uiText("getSnapshot")}
              title={uiText("refreshSnapshot")}
              disabled={!ready}
              onClick={live.requestSnapshot}
            >
              <Icon name="refresh" />
              <span>{uiText("refresh")}</span>
            </button>
          )}
          {enlarged ? (
            <button
              className="live-viewport-zoom"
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
              className="live-viewport-zoom"
              title={uiText("zoom")}
              aria-haspopup="dialog"
              ref={zoomButton}
              onClick={() => setZoom(true)}
            >
              <Icon name="zoom" />
            </button>
          )}
          {canControl && (
            <button
              type="button"
              className="live-viewport-stop"
              aria-label={uiText("revokeControlNow")}
              title={uiText("revokeControlNow")}
              onClick={live.stop}
              disabled={!live.connected || !info.available}
            >
              <Icon name="stop" />
              {uiText("stop")}
            </button>
          )}
        </div>
      </div>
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
      {leaseId && info.kind === "browser" && (
        <AddressBar
          key={leaseId}
          navigate={(url) => !!live.sendInput({ type: "navigate", url }, leaseId)}
        />
      )}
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
      <SurfaceCanvas
        size={{ width: Math.max(1, info.width), height: Math.max(1, info.height) }}
        title={info.title}
        leaseId={leaseId}
        frame={live.frame}
        media={live.media}
        muted={muted}
        overlay={live.overlay}
        sendInput={live.sendInput}
        imageLoaded={live.imageLoaded}
        videoReady={live.videoReady}
        placeholder={placeholder}
      />
      {live.overlay?.overlay.label && (
        <span className="live-viewport-caption" role="status">
          {live.overlay.overlay.label}
        </span>
      )}
      {leaseId && (
        <div className="live-viewport-inputs">
          <div className="live-viewport-tools" role="group" aria-label={uiText("remoteNavigation")}>
            {navigation.map((action) => (
              <button
                type="button"
                key={action}
                onClick={() => live.sendInput({ type: "nav", action }, leaseId)}
              >
                {navigationLabels[action]}
              </button>
            ))}
          </div>
          <form
            className="live-viewport-text"
            onSubmit={(event) => {
              event.preventDefault();
              if (text && live.sendInput({ type: "text", text }, leaseId)) setDraft(undefined);
            }}
          >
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
    </>
  );

  return (
    <section
      className="live-viewport"
      aria-label={uiText("liveViewport")}
      data-open={open || undefined}
    >
      <header className="live-viewport-heading">
        <Icon name={android ? "phone" : "screen"} />
        <strong title={info.title}>
          {android && !open ? captureLabels[info.projection ?? "idle"] : info.title}
        </strong>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? uiText("closePreview") : android ? uiText("viewScreen") : uiText("openPreview")}
          <Icon name={open ? "up" : "down"} />
        </button>
      </header>
      <div id={id} hidden={!open}>
        {open &&
          (enlarged ? (
            <dialog
              className="live-viewport-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${id}-title`}
              ref={dialog}
              onCancel={(event) => {
                event.preventDefault();
                restore();
              }}
            >
              <div className="live-viewport-body">
                <strong id={`${id}-title`}>{info.title}</strong>
                {content}
              </div>
            </dialog>
          ) : (
            <div className="live-viewport-body">{content}</div>
          ))}
      </div>
    </section>
  );
}
