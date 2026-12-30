import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { matches, type Content, type Tab } from "./content";
import {
  close,
  focused,
  groups,
  initialLayout,
  open,
  openBeside,
  pin,
  select,
  selected,
  type CloseAction,
  type Layout,
} from "./model";
import { readLayouts, saveLayouts } from "./storage";

export type StartDrag = (event: PointerEvent, content: Content) => void;

export function useCanvas(scope: string, initial?: Content) {
  const [layouts, setLayouts] = useState(readLayouts);
  const drag = useRef<StartDrag | null>(null);
  const beforeActivate = useRef<((tab: Tab) => void) | null>(null);
  const layout = useMemo(
    () => layouts.get(scope) ?? initialLayout(initial),
    [layouts, scope, initial],
  );
  const panes = useMemo(() => groups(layout.root), [layout.root]);
  const tabs = useMemo(() => panes.flatMap((pane) => pane.tabs), [panes]);
  const current = focused(layout);
  useLayoutEffect(() => {
    if (initial && !layouts.has(scope)) setLayouts(new Map(layouts).set(scope, layout));
  }, [layouts, initial, layout, scope]);
  useEffect(() => saveLayouts(layouts), [layouts]);

  function change(apply: (previous: Layout) => Layout) {
    setLayouts((all) => {
      const previous = all.get(scope) ?? layout;
      const next = apply(previous);
      return previous === next ? all : new Map(all).set(scope, next);
    });
  }

  function activate(tab?: Tab) {
    if (tab && tab.id !== current.active) beforeActivate.current?.(tab);
  }

  return {
    scope,
    layout,
    tabs,
    panes,
    drag,
    beforeActivate,
    selection: selected(current),
    active: current.active,
    maximized: layout.maximized,
    startDrag: (event: PointerEvent, content: Content) => {
      drag.current?.(event, content);
    },
    open(content: Content) {
      activate(tabs.find((tab) => matches(tab, content)));
      change((state) => open(state, content));
    },
    openBeside(chat: Content, content: Content) {
      change((state) => openBeside(state, chat, content));
    },
    select(id: string) {
      activate(tabs.find((tab) => tab.id === id));
      change((state) => {
        const pane = groups(state.root).find((p) => p.tabs.some((t) => t.id === id));
        return pane ? select(state, pane, id) : state;
      });
    },
    close(action: CloseAction, id?: string) {
      change((state) => close(state, action, id).layout);
    },
    pin(id: string) {
      change((state) => pin(state, id));
    },
    maximize(value?: boolean) {
      change((state) =>
        state.root.kind === "split" ? { ...state, maximized: value ?? !state.maximized } : state,
      );
    },
    commit(next: Layout) {
      activate(selected(focused(next)));
      change(() => next);
    },
  };
}

export type CanvasController = ReturnType<typeof useCanvas>;
