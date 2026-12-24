import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { keepTabWithin } from "../ui/overlays";
import { ratioLimits, sidebarLimits, usePaneSizes, type StageSide } from "./layoutState";

function ResizeHandle({
  label,
  value,
  limits,
  step,
  delta,
  onChange,
}: {
  label: string;
  value: number;
  limits: typeof sidebarLimits;
  step: number;
  delta: (pixels: number) => number;
  onChange: (next: number | undefined, commit?: boolean) => void;
}) {
  const drag = useRef<{ pointer: number; x: number; value: number }>(null);
  function cancel() {
    drag.current = null;
    onChange(undefined);
  }
  return (
    <div
      className="shell-resize"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={value}
      tabIndex={0}
      onDoubleClick={() => onChange(limits.fallback, true)}
      onKeyDown={(event) => {
        const next = {
          ArrowLeft: value - step,
          ArrowRight: value + step,
          Home: limits.min,
          End: limits.max,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onChange(next, true);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        drag.current = { pointer: event.pointerId, x: event.clientX, value };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId)
          onChange(start.value + delta(event.clientX - start.x));
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.pointer !== event.pointerId) return;
        drag.current = null;
        onChange(start.value + delta(event.clientX - start.x), true);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={() => {
        if (drag.current) cancel();
      }}
    />
  );
}

export function Layout({
  rail,
  explorer,
  chat,
  stage,
  stageSide,
  drawer,
  drawerButton,
  onCloseDrawer,
  mobilePane,
  maximized,
}: {
  rail: ReactNode;
  explorer: ReactNode;
  chat?: ReactNode;
  stage?: ReactNode;
  stageSide: StageSide;
  drawer: boolean;
  drawerButton: RefObject<HTMLElement | null>;
  onCloseDrawer: () => void;
  mobilePane: "chat" | "stage";
  maximized: boolean;
}) {
  const { sidebar, ratio } = usePaneSizes();
  const panes = useRef<HTMLElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (drawer) {
      const nav = navigation.current;
      (nav?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? nav)?.focus({
        preventScroll: true,
      });
    } else if (wasOpen.current) {
      const opener = drawerButton.current;
      drawerButton.current = null;
      if (opener?.isConnected && opener.getClientRects().length)
        opener.focus({ preventScroll: true });
      else
        Array.from(
          panes.current?.querySelectorAll<HTMLElement>(
            '[aria-label="Open navigation"], .stage-back',
          ) ?? [],
        )
          .find((element) => element.getClientRects().length)
          ?.focus({ preventScroll: true });
    }
    wasOpen.current = drawer;
  }, [drawer, drawerButton]);
  const split = !!chat && !!stage && !maximized;
  const style = {
    "--explorer-width": sidebar.value + "px",
    "--chat-ratio": ratio.value + "%",
  } as CSSProperties;
  return (
    <div className="workspace-shell" data-drawer={drawer} style={style}>
      <button
        className="shell-drawer-backdrop"
        type="button"
        onClick={onCloseDrawer}
        aria-label="Close navigation"
        tabIndex={-1}
      />
      <div
        className="shell-navigation"
        ref={navigation}
        role={drawer ? "dialog" : undefined}
        aria-label={drawer ? "Navigation" : undefined}
        aria-modal={drawer || undefined}
        tabIndex={drawer ? -1 : undefined}
        onKeyDown={drawer ? keepTabWithin : undefined}
      >
        {rail}
        {explorer}
      </div>
      {explorer && (
        <ResizeHandle
          label="Resize Explorer"
          value={sidebar.value}
          limits={sidebarLimits}
          step={16}
          delta={(pixels) => pixels}
          onChange={sidebar.change}
        />
      )}
      <main
        className="shell-panes"
        ref={panes}
        inert={drawer}
        data-side={stageSide}
        data-mobile-pane={chat ? mobilePane : "stage"}
        data-split={split}
        data-maximized={maximized}
      >
        {chat && (
          <section className="chat-pane" aria-label="Chat">
            {chat}
          </section>
        )}
        {split && (
          <ResizeHandle
            label="Resize chat and stage"
            value={ratio.value}
            limits={ratioLimits}
            step={stageSide === "left" ? -3 : 3}
            delta={(pixels) =>
              (pixels * (stageSide === "left" ? -100 : 100)) / (panes.current?.clientWidth || 1)
            }
            onChange={ratio.change}
          />
        )}
        {stage}
      </main>
    </div>
  );
}
