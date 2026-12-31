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
  restoreContentFocus,
  select,
  selected,
  type CloseAction,
  type Layout,
} from "./model";
import { prepare, workbench, syncPanels } from "./workbench";
import { readLayouts, saveLayouts } from "./storage";

export type StartDrag = (event: PointerEvent, content: Content) => void;

export function useCanvas(scope: string, initial?: Content, studio = false) {
  const [layouts, setLayouts] = useState(readLayouts);
  const [compact, setCompact] = useState(false);
  const drag = useRef<StartDrag | null>(null);
  const beforeActivate = useRef<((tab: Tab) => void) | null>(null);
  const layout = useMemo(
    () =>
      studio ? prepare(layouts, scope, initial) : (layouts.get(scope) ?? initialLayout(initial)),
    [layouts, scope, initial, studio],
  );
  const panes = useMemo(() => groups(layout.root), [layout.root]);
  const tabs = useMemo(() => panes.flatMap((pane) => pane.tabs.filter((t) => !t.hidden)), [panes]);
  const current = focused(layout);
  useLayoutEffect(() => {
    if ((studio || initial) && layouts.get(scope) !== layout)
      setLayouts((all) => {
        if (all !== layouts) return all;
        const next = new Map(all);
        next.delete(scope);
        next.set(scope, layout);
        return next;
      });
  }, [layouts, initial, layout, scope, studio]);
  useEffect(() => saveLayouts(layouts), [layouts]);

  function change(apply: (previous: Layout) => Layout) {
    setLayouts((all) => {
      const previous = all === layouts ? layout : (all.get(scope) ?? layout);
      const next = apply(previous);
      if (previous === next && all.get(scope) === next) return all;
      const cache = new Map(all);
      if (studio) syncPanels(cache, scope, previous, next);
      cache.delete(scope);
      cache.set(scope, next);
      return cache;
    });
  }

  function activate(tab?: Tab) {
    if (tab && tab.id !== current.active) beforeActivate.current?.(tab);
  }

  return {
    scope,
    compact,
    setCompact,
    reset: () => change((s) => workbench({ ...s, maximized: false })),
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
    restoreFocus() {
      change(restoreContentFocus);
    },
  };
}

export type CanvasController = ReturnType<typeof useCanvas>;
