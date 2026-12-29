import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FileIcon } from "../panels/Icon";
import { ShellIcon } from "./icons";
import { ContextMenu } from "../ui/overlays";
import { useScrollEdges } from "../ui/scrollEdges";
import { unpinnedTargets, type CloseAction, type StageTab, type StageTabs } from "./stageTabs";
import "./stage.css";

const icons = {
  board: "board",
  diff: "changes",
  plugin: "view",
  screen: "screen",
  tasks: "tasks",
  trace: "terminal",
  devices: "device",
  search: "search",
};

const closeEntries: readonly [CloseAction, string][] = [
  ["tab", "Close"],
  ["others", "Close Others"],
  ["left", "Close to the Left"],
  ["right", "Close to the Right"],
  ["all", "Close All"],
];

export function Stage({
  tabs,
  label,
  scope,
  onSwap,
  onBack,
  onClose,
  permissions,
  children,
}: {
  tabs: StageTabs;
  label: (tab: StageTab) => string;
  scope: string;
  onSwap?: () => void;
  onBack: () => void;
  onClose: (action: CloseAction, id?: string) => void;
  permissions?: ReactNode;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement; scope: string }>();
  const root = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const lastClosed = useRef(false);
  const panelId = useId();
  const selection = tabs.selection;
  const menuTab = menu?.scope === scope ? tabs.tabs.find((tab) => tab.id === menu.id) : undefined;
  useScrollEdges(strip, tabs.tabs);

  useEffect(() => {
    const scroller = strip.current;
    if (!scroller) return;
    function wheel(event: WheelEvent) {
      if (
        !scroller ||
        event.deltaX ||
        !event.deltaY ||
        event.ctrlKey ||
        scroller.scrollWidth <= scroller.clientWidth
      )
        return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientWidth : 1;
      scroller.scrollLeft += event.deltaY * unit;
    }
    scroller.addEventListener("wheel", wheel, { passive: false });
    return () => scroller.removeEventListener("wheel", wheel);
  }, []);

  useLayoutEffect(() => {
    const active = tabs.active && buttons.current.get(tabs.active);
    const scroller = strip.current;
    if (!active || !scroller) return;
    const tab = active.parentElement ?? active;
    const edge = scroller.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    const offset =
      rect.left < edge.left
        ? rect.left - edge.left
        : rect.right > edge.right
          ? rect.right - edge.right
          : 0;
    if (offset) {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      scroller.scrollBy?.({ left: offset, behavior: reduced ? "instant" : "smooth" });
    }
    if (lastClosed.current) {
      lastClosed.current = false;
      active.focus({ preventScroll: true });
    }
  }, [scope, tabs.active, tabs.tabs]);

  function close(action: CloseAction, id?: string) {
    lastClosed.current = !!id && id === tabs.active && tabs.tabs.length > 1 && action === "tab";
    onClose(action, id);
  }

  return (
    <section className="content-stage" aria-label="Content Stage" ref={root}>
      <header className="stage-tabbar" ref={bar}>
        <button className="shell-action shell-mobile stage-back" type="button" onClick={onBack}>
          <ShellIcon name="back" size={14} /> Chat
        </button>
        <div className="stage-tab-edges">
          <div className="stage-tab-track" role="tablist" aria-label="Stage tabs" ref={strip}>
            {tabs.tabs.map((tab, i) => {
              const active = tab.id === tabs.active;
              const title = label(tab);
              return (
                <div
                  className="stage-tab"
                  key={tab.id}
                  role="presentation"
                  data-active={active}
                  onContextMenu={(event) => {
                    const anchor = buttons.current.get(tab.id);
                    if (!anchor) return;
                    event.preventDefault();
                    setMenu({ id: tab.id, anchor, scope });
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    if (!tab.pinned) close("tab", tab.id);
                  }}
                >
                  <button
                    ref={(el) => {
                      if (el) buttons.current.set(tab.id, el);
                      else buttons.current.delete(tab.id);
                    }}
                    id={`${panelId}-tab-${i}`}
                    className="stage-tab-select"
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={active ? panelId : undefined}
                    aria-label={title}
                    title={
                      tab.kind === "file"
                        ? tab.ref.path
                        : tab.kind === "diff"
                          ? tab.file.path
                          : title
                    }
                    tabIndex={active ? 0 : -1}
                    onClick={() => tabs.select(tab.id)}
                    onKeyDown={(event) => {
                      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                        event.preventDefault();
                        setMenu({ id: tab.id, anchor: event.currentTarget, scope });
                        return;
                      }
                      if (event.key === "Delete" && !tab.pinned) {
                        event.preventDefault();
                        close("tab", tab.id);
                        return;
                      }
                      const count = tabs.tabs.length;
                      const next = {
                        ArrowLeft: (i - 1 + count) % count,
                        ArrowRight: (i + 1) % count,
                        Home: 0,
                        End: count - 1,
                      }[event.key];
                      if (next === undefined) return;
                      event.preventDefault();
                      const id = tabs.tabs[next].id;
                      tabs.select(id);
                      buttons.current.get(id)?.focus({ preventScroll: true });
                    }}
                  >
                    {tab.kind === "file" ? (
                      <FileIcon name={title} />
                    ) : (
                      <ShellIcon name={icons[tab.kind]} size={14} />
                    )}
                    <span>{title}</span>
                  </button>
                  {tab.pinned ? (
                    <span className="stage-tab-pin" title="Pinned" aria-label="Pinned">
                      <ShellIcon name="pin" size={12} />
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="stage-tab-close"
                      aria-label={`Close tab ${title}`}
                      title="Close tab"
                      tabIndex={active ? 0 : -1}
                      onClick={() => close("tab", tab.id)}
                    >
                      <ShellIcon name="close" size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="stage-actions">
          {permissions}
          {selection && selection.kind !== "trace" && selection.kind !== "search" && (
            <button
              className="shell-icon"
              type="button"
              aria-pressed={!!selection.pinned}
              aria-label={selection.pinned ? "Unpin from workbench" : "Pin across conversations"}
              title={selection.pinned ? "Unpin from workbench" : "Pin across conversations"}
              onClick={() => tabs.pin(selection.id)}
            >
              <ShellIcon name="pin" size={14} />
            </button>
          )}
          {onSwap && (
            <button
              className="shell-icon shell-desktop"
              type="button"
              aria-label="Swap panes"
              title="Swap panes · Alt+S"
              aria-keyshortcuts="Alt+S"
              onClick={onSwap}
            >
              <ShellIcon name="swap" size={14} />
            </button>
          )}
          {onSwap && (
            <button
              className="shell-icon shell-desktop"
              type="button"
              aria-label={tabs.maximized ? "Restore stage" : "Maximize stage"}
              title={tabs.maximized ? "Restore stage" : "Maximize stage"}
              onClick={() => tabs.maximize()}
            >
              <ShellIcon name={tabs.maximized ? "restore" : "maximize"} size={14} />
            </button>
          )}
          <button
            className="shell-icon"
            type="button"
            aria-label="Close stage"
            title="Close all unpinned tabs"
            onClick={() => close("all")}
          >
            <ShellIcon name="close" size={14} />
          </button>
        </div>
      </header>
      <div
        className="stage-body"
        role="tabpanel"
        id={panelId}
        aria-labelledby={selection ? `${panelId}-tab-${tabs.tabs.indexOf(selection)}` : undefined}
      >
        {children}
      </div>
      {menuTab && menu && root.current && bar.current && (
        <ContextMenu
          anchor={menu.anchor}
          below={bar.current}
          bounds={root.current}
          label="Stage tab actions"
          onClose={() => setMenu(undefined)}
          items={[
            ...closeEntries.map(([action, text]) => ({
              label: text,
              disabled: !unpinnedTargets(tabs.tabs, menuTab.id, action),
              run: () => close(action, menuTab.id),
            })),
            {
              label: menuTab.pinned ? "Unpin" : "Pin",
              separator: true,
              run: () => tabs.pin(menuTab.id),
            },
          ]}
        />
      )}
    </section>
  );
}
