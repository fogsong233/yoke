import { t as uiText, useLocale, type MessageKey } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Menu } from "../ui/Tool";
import { Icon } from "../ui/icons";
import { ContextMenu } from "../ui/overlays";
import { useScrollEdges } from "../ui/scrollEdges";
import type { CanvasProps } from "./Canvas";
import type { Tab } from "./content";
import { fits, type Size } from "./geometry";
import {
  close,
  focused,
  merge,
  move,
  select,
  selected,
  type CloseAction,
  type Group,
  type Layout,
} from "./model";

const symbols = {
  board: "board",
  diff: "changes",
  plugin: "view",
  screen: "device",
  chat: "chat",
  tasks: "tasks",
  trace: "terminal",
  search: "search",
};
const closeActions = [
  ["tab", "close"],
  ["others", "closeOthers"],
  ["left", "closeToTheLeft"],
  ["right", "closeToTheRight"],
  ["all", "closeAll"],
] as const satisfies readonly [CloseAction, MessageKey][];
type Props = CanvasProps & {
  pane: Group;
  compact: boolean;
  size: Size;
  commit: (next: Layout) => void;
  keyboardFocus: RefObject<string | null>;
  panelId: string;
};

function useTabStrip(
  active: string | undefined,
  keyboardFocus: RefObject<string | null>,
  focused: boolean,
) {
  const strip = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useScrollEdges(strip, active);
  useEffect(() => {
    const el = strip.current!;
    function scroll(e: WheelEvent) {
      if (!e.deltaY || e.deltaX || e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += e.deltaY * scale;
    }
    el.addEventListener("wheel", scroll, { passive: false });
    return () => el.removeEventListener("wheel", scroll);
  }, []);
  useLayoutEffect(() => {
    const button = active && buttons.current.get(active);
    if (!button) return;
    button.parentElement?.scrollIntoView?.({
      behavior: "instant",
      block: "nearest",
      inline: "nearest",
    });
    if (focused && keyboardFocus.current === active) {
      keyboardFocus.current = null;
      button.focus({ preventScroll: true });
    }
  }, [active, keyboardFocus, focused]);
  return { strip, buttons };
}

export function TabBar({
  canvas,
  pane,
  compact,
  size,
  label,
  actions,
  icon,
  onClose,
  onOpen,
  onActivate,
  panelMenu,
  commit,
  keyboardFocus,
  panelId,
}: Props) {
  useLocale();
  const bar = useRef<HTMLDivElement>(null);
  const { strip, buttons } = useTabStrip(
    pane.active,
    keyboardFocus,
    pane.id === canvas.layout.focus,
  );
  const [menu, setMenu] = useState<{ anchor: HTMLElement; tab?: Tab }>();
  const { layout } = canvas;
  const tabs = compact ? canvas.tabs : pane.tabs.filter((t) => !t.hidden);
  const current = selected(pane);
  const target = menu?.tab ? tabs.find((t) => t.id === menu.tab?.id) : current;
  const owner = (tab: Tab) => canvas.panes.find((p) => p.tabs.includes(tab))!;
  const activePane = target ? owner(target) : pane;
  function split(edge: "right" | "bottom") {
    if (!target || compact) return;
    const next = move(layout, target, { group: activePane.id, edge });
    return next !== layout && fits(next.root, size) ? next : undefined;
  }
  const right = split("right");
  const bottom = menu && split("bottom");
  function toggle() {
    if (layout.root.kind === "split" && !compact)
      commit({ ...layout, focus: activePane.id, maximized: !layout.maximized });
  }
  function activate(tab: Tab) {
    if (canvas.active === tab.id) onActivate?.(tab);
    else commit(select(layout, owner(tab), tab.id));
  }
  function dismiss(tab: Tab, action: CloseAction = "tab") {
    const next = close(layout, action, tab.id);
    if (!next.removed.length) return;
    if (next.removed.some((t) => t.id === canvas.active))
      keyboardFocus.current = focused(next.layout).active ?? null;
    commit(next.layout);
    onClose?.(next.removed);
  }

  const items = () => [
    ...(target && panelMenu ? panelMenu(target) : []),
    ...(onOpen && !menu?.tab ? [{ label: uiText("openResource"), run: onOpen }] : []),
    ...(right ? [{ label: uiText("splitRight"), run: () => commit(right) }] : []),
    ...(bottom ? [{ label: uiText("splitDown"), run: () => commit(bottom) }] : []),
    ...(layout.root.kind === "split"
      ? [
          ...(!compact
            ? [
                {
                  label: layout.maximized ? uiText("restoreGroups") : uiText("maximizeGroup"),
                  run: toggle,
                },
              ]
            : []),
          { label: uiText("mergeWithAdjacentGroup"), run: () => commit(merge(layout, activePane)) },
          ...(canvas.panes.length > 2
            ? [
                {
                  label: uiText("mergeAllGroups"),
                  run: () => commit(merge(layout, activePane, true)),
                },
              ]
            : []),
        ]
      : []),
    ...(target
      ? [
          {
            label: target.pinned ? uiText("unpin") : uiText("pin"),
            separator: true,
            run: () => canvas.pin(target.id),
          },
          ...closeActions.map(([action, title]) => ({
            label: uiText(title),
            run: () => dismiss(target, action),
            disabled: !close(layout, action, target.id).removed.length,
          })),
        ]
      : []),
  ];
  return (
    <div
      className="canvas-bar"
      data-navigation={current?.kind === "panel"}
      ref={bar}
      onDoubleClick={(e) => {
        if (
          e.target instanceof Element &&
          e.currentTarget.contains(e.target) &&
          !e.target.closest(".canvas-tool,.canvas-actions")
        )
          toggle();
      }}
      onPointerDown={(e) => {
        if (
          e.target instanceof Element &&
          e.currentTarget.contains(e.target) &&
          !e.target.closest("button,input,[role=menu],.canvas-actions") &&
          current
        )
          canvas.startDrag(e, current);
      }}
    >
      <div className="canvas-strip">
        <div className="canvas-tabs" role="tablist" aria-label={uiText("groupTabs")} ref={strip}>
          {tabs.map((tab, index) => {
            const active = tab.id === pane.active;
            const title = label(tab);
            return (
              <div
                key={tab.id}
                className="canvas-tab"
                data-panel={tab.kind === "panel" ? tab.panel : undefined}
                data-kind={tab.kind}
                data-active={active}
                data-tab={tab.id}
                role="presentation"
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ tab, anchor: e.currentTarget });
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button !== 1) return;
                  e.preventDefault();
                  if (!tab.pinned) dismiss(tab);
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={active ? panelId : undefined}
                  tabIndex={active || (!pane.active && index === 0) ? 0 : -1}
                  aria-label={title}
                  title={
                    tab.kind === "file" ? tab.ref.path : tab.kind === "diff" ? tab.file.path : title
                  }
                  ref={(el) => {
                    if (el) buttons.current.set(tab.id, el);
                    else buttons.current.delete(tab.id);
                  }}
                  onClick={() => activate(tab)}
                  onPointerDown={(event) => canvas.startDrag(event, tab)}
                  onDragStart={(event) => event.preventDefault()}
                  onKeyDown={(e) => {
                    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                      e.preventDefault();
                      setMenu({ anchor: e.currentTarget, tab });
                      return;
                    }
                    if (e.key === "Delete" && !tab.pinned) {
                      e.preventDefault();
                      dismiss(tab);
                      return;
                    }
                    const next = {
                      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
                      ArrowRight: (index + 1) % tabs.length,
                      Home: 0,
                      End: tabs.length - 1,
                    }[e.key];
                    if (next === undefined) return;
                    e.preventDefault();
                    keyboardFocus.current = tabs[next].id;
                    activate(tabs[next]);
                  }}
                >
                  {icon?.(tab) ??
                    (tab.kind === "panel" ? (
                      <Icon
                        name={
                          {
                            files: "files",
                            projects: "projectTree",
                            changes: "branch",
                            sessions: "sessions",
                            devices: "hosts",
                            usage: "usage",
                          }[tab.panel]
                        }
                        size={16}
                      />
                    ) : tab.kind === "file" || tab.kind === "chat" ? null : (
                      <Icon name={symbols[tab.kind]} size={14} />
                    ))}
                  <span>{title}</span>
                </button>
                {(tab.kind !== "panel" || tab.pinned) && (
                  <button
                    type="button"
                    className="canvas-tool"
                    aria-label={
                      tab.pinned
                        ? uiText("unpinParameter", { arg1: title })
                        : uiText("closeTabParameter", { arg1: title })
                    }
                    title={tab.pinned ? uiText("unpin") : uiText("closeTab")}
                    tabIndex={active ? 0 : -1}
                    data-pinned={tab.pinned}
                    onClick={() => (tab.pinned ? canvas.pin(tab.id) : dismiss(tab))}
                  >
                    <Icon name={tab.pinned ? "pin" : "close"} size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {tabs.length > 1 && (
        <Menu
          icon="chevronDown"
          label={uiText("studioTabs")}
          items={tabs.map((t) => ({ key: t.id, label: label(t), run: () => activate(t) }))}
        />
      )}
      {current && actions && <div className="canvas-actions">{actions(current)}</div>}
      {current?.kind === "panel" && !current.pinned && (
        <button
          type="button"
          className="canvas-tool panel-close"
          aria-label={uiText("closeTabParameter", { arg1: label(current) })}
          title={uiText("closeTab")}
          onClick={() => dismiss(current)}
        >
          <Icon name="close" size={16} />
        </button>
      )}
      {layout.maximized && !compact && (
        <button
          type="button"
          className="canvas-tool"
          title={uiText("restoreGroups")}
          aria-label={uiText("restoreGroups")}
          onClick={toggle}
        >
          <Icon name="restore" size={15} />
        </button>
      )}
      {(target || onOpen || layout.root.kind === "split") && (
        <button
          type="button"
          className="canvas-tool"
          title={uiText("groupActions")}
          aria-label={uiText("groupActions")}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => setMenu(menu ? undefined : { anchor: e.currentTarget })}
        >
          <Icon name="more" />
        </button>
      )}
      {menu &&
        bar.current &&
        createPortal(
          <ContextMenu
            anchor={menu.anchor}
            below={bar.current}
            label={uiText("groupActions")}
            items={items()}
            onClose={() => setMenu(undefined)}
          />,
          document.body,
        )}
    </div>
  );
}
