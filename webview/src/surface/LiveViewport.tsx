import { useEffect, useId, useRef, useState } from "react";
import { SurfaceCanvas } from "./SurfaceCanvas";
import type { SurfaceTransport } from "./transport";
import type { SurfaceHumanInput, SurfaceInfo, SurfaceRouteTier } from "./types";
import { useLiveSurface } from "./useLiveSurface";
import "./live-viewport.css";

const tiers: Record<SurfaceRouteTier, string> = {
  direct: "Direct",
  relay: "TURN 省流",
  server: "Snapshot",
};

const navigationLabels = {
  back: "返回",
  forward: "前进",
  home: "主页",
  recents: "最近应用",
  reload: "刷新",
};

type Navigation = Extract<SurfaceHumanInput, { type: "nav" }>["action"];

export interface LiveViewportProps {
  surface: SurfaceInfo;
  transport: SurfaceTransport;
  workspaceId?: string;
  canControl?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function TextInput({ send }: { send: (text: string) => boolean }) {
  const [text, setText] = useState("");
  return (
    <form
      className="live-viewport-text"
      onSubmit={(event) => {
        event.preventDefault();
        if (text && send(text)) setText("");
      }}
    >
      <input
        type="text"
        aria-label="远程文字"
        placeholder="输入远程文字"
        maxLength={16_384}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" disabled={!text}>
        发送
      </button>
    </form>
  );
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
  const [inlineOpen, setInlineOpen] = useState(defaultOpen);
  const [zoom, setZoom] = useState(false);
  const open = controlledOpen ?? inlineOpen;
  const enlarged = open && zoom;
  const dialog = useRef<HTMLDialogElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const id = useId();
  const live = useLiveSurface(surface, transport, open, canControl, workspaceId);
  const info = live.surface;
  const leaseId = live.ownedLeaseId;
  const mode = live.mode === "human" ? "人工接管中" : live.mode === "ai" ? "AI 控制中" : "只读观看";
  const network = live.tier ? tiers[live.tier] : live.offline ? "连接已断开" : "连接中";
  const controlAvailable = canControl && !!live.tier && info.available;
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
      <div className="live-viewport-tools" role="group" aria-label="视口操作">
        <button
          type="button"
          className="live-viewport-takeover"
          onClick={live.takeOver}
          disabled={!controlAvailable || !live.takeoverAllowed}
        >
          接管
        </button>
        <button type="button" onClick={live.handBack} disabled={!leaseId || !!live.pending}>
          交回 AI
        </button>
        <button
          type="button"
          className="live-viewport-stop"
          onClick={live.stop}
          disabled={!canControl || !live.connected || !info.available}
        >
          急停撤权
        </button>
        {live.tier === "server" && info.available && (
          <button type="button" onClick={live.requestSnapshot}>
            获取快照
          </button>
        )}
        {enlarged ? (
          <button type="button" onClick={restore}>
            退出放大
          </button>
        ) : (
          <button
            type="button"
            aria-haspopup="dialog"
            ref={zoomButton}
            onClick={() => setZoom(true)}
          >
            放大
          </button>
        )}
      </div>
      <div className="live-viewport-status">
        <span role="status">{mode}</span>
        {live.secondsLeft !== undefined && (
          <span role="timer" aria-label="剩余租约">
            {live.secondsLeft} 秒
          </span>
        )}
        {info.available && (
          <span className="live-viewport-tier" data-tier={live.tier}>
            {network}
          </span>
        )}
        {live.waitingForControlState && <span role="status">正在确认控制状态</span>}
        {leaseId && live.frame?.coordinatesReady === false && (
          <span role="status">等待当前布局确认</span>
        )}
        {live.pending && (
          <span role="status">
            {
              {
                takeover: "等待设备确认接管",
                handoff: "正在交回控制权",
                stop: "正在撤销控制权",
              }[live.pending]
            }
          </span>
        )}
      </div>
      {live.error && (
        <div className="live-viewport-error" role="alert">
          {live.error}
        </div>
      )}
      <SurfaceCanvas
        size={{ width: Math.max(1, info.width), height: Math.max(1, info.height) }}
        title={info.title}
        leaseId={leaseId}
        frame={live.frame}
        overlay={live.overlay}
        sendInput={live.sendInput}
        imageLoaded={live.imageLoaded}
        placeholder={
          !info.available ? "设备画面不可用" : live.offline ? "等待设备重连" : "等待画面"
        }
      />
      {live.overlay?.overlay.label && (
        <span className="live-viewport-caption" role="status">
          {live.overlay.overlay.label}
        </span>
      )}
      {leaseId && (
        <div className="live-viewport-inputs">
          <div className="live-viewport-tools" role="group" aria-label="远程导航">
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
          <TextInput
            key={leaseId}
            send={(text) => live.sendInput({ type: "text", text }, leaseId)}
          />
        </div>
      )}
    </>
  );

  return (
    <section className="live-viewport" aria-label="Live Viewport">
      <header className="live-viewport-heading">
        <strong>{info.title}</strong>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? "收起预览" : "打开预览"}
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
