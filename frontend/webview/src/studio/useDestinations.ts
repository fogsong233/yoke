import { useLayoutEffect, useRef } from "react";
import { pluginViewTitle } from "../plugin/PluginView";
import { useCanvas, type Content, type Tab } from "../layout";
import { matches } from "../layout/content";
import { reconcile } from "../state/reconcile";
import type { useFollow } from "./Follow";
import type { StudioProps } from "./types";

export function useDestinations(app: StudioProps, view: ReturnType<typeof useFollow>) {
  const {
    server,
    controllers: { session, inspector },
    nav,
  } = app;
  const ws = session.activeWs;
  const binding = ws?.view;
  const pluginTitle = pluginViewTitle(ws && server.pluginStates?.[ws.id], ws);
  const plugin: Content | undefined =
    binding && ws
      ? { kind: "plugin", owner: ws.id, viewId: binding.viewId, title: pluginTitle }
      : undefined;
  const chat: Content | undefined = ws ? { kind: "chat", owner: ws.id } : undefined;
  const standalone = binding?.mode === "standalone";
  const canvas = useCanvas(view.scope, standalone ? plugin : chat, true);
  const { route } = nav;
  const search = inspector.taskSearch?.requestId;
  const routed = useRef<{
    owner?: string;
    scope: string;
    panel?: string;
    file?: typeof route.file;
    board?: string;
    devices?: boolean;
    message?: string;
    maximized?: boolean;
    search?: number;
    sent?: boolean;
  }>(null);
  const followed = useRef<{ scope: string; resource: Content }>(null);
  const launched = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    if (!server.initialized || route !== nav.route || (route.workspace && !ws)) return;
    const previous = routed.current;
    const current = {
      owner: ws?.id,
      scope: view.scope,
      panel: route.panel,
      file: route.file,
      board: route.board,
      devices: route.devices,
      message: route.message,
      maximized: route.maximized,
      search,
      sent: route.sent,
    };
    const switched = previous?.scope !== view.scope;
    const changed = previous?.owner !== ws?.id;
    const requested = session.requestedChat.current === route;
    session.requestedChat.current = null;
    routed.current = current;
    if (view.following && chat && view.resource) {
      const target = { scope: view.scope, resource: view.resource };
      if (
        switched ||
        !followed.current ||
        reconcile(followed.current, target) !== followed.current
      ) {
        followed.current = target;
        canvas.openBeside(chat, view.resource);
      }
    } else followed.current = null;
    if (view.carry) {
      canvas.open(view.carry);
      view.setCarry(undefined);
    }
    if (!requested && previous && reconcile(previous, current) === previous) return;
    if (standalone && plugin) {
      if (switched || changed) canvas.open(plugin);
      return;
    }
    // useCanvas seeds new layouts. Returning to a project must also respect
    // an intentional layout with no remaining chat tabs.
    if (chat && (requested || (changed && !switched)) && !view.carry && !view.resource) {
      canvas.open(chat);
    }
    if (
      ws &&
      plugin &&
      binding &&
      (binding.mode === "split" || binding.mode === "fullscreen") &&
      launched.current.get(ws.id) !== binding.viewId
    ) {
      launched.current.set(ws.id, binding.viewId);
      if (!canvas.tabs.some((tab) => matches(tab, plugin))) {
        canvas.open(plugin);
        if (binding.mode === "fullscreen") canvas.maximize(true);
      }
    }
    if (search != null && previous?.search !== search)
      canvas.open({ kind: "search", requestId: search });
    if ((route.message || route.sent) && chat) canvas.open(chat);
    if (route.devices) canvas.open({ kind: "panel", panel: "devices" });
    else if (route.board && inspector.boardProject)
      canvas.open({ kind: "board", projectId: route.board });
    else if (route.panel === "files" && route.file && route.file.path !== "." && ws) {
      const { owner = ws.id, ...ref } = route.file;
      canvas.open({ kind: "file", owner, ref });
      if (route.maximized) canvas.maximize(true);
    } else if (route.panel && !view.following && (previous?.panel !== route.panel || changed))
      canvas.open({ kind: "panel", panel: route.panel });
  });

  function close(removed: Tab[]) {
    for (const tab of removed) {
      if (tab.kind === "search" && tab.requestId === search) inspector.cancelTaskSearch();
      if (tab.kind === "board" && tab.projectId === route.board)
        nav.patch({ board: undefined }, "replace");
      if (tab.kind === "panel" && tab.panel === "devices" && route.devices)
        nav.patch({ devices: undefined }, "replace");
      if (
        tab.kind === "file" &&
        tab.ref.path === route.file?.path &&
        tab.owner === (route.file.owner ?? ws?.id)
      )
        nav.patch({ panel: undefined, file: undefined, maximized: undefined }, "replace");
    }
  }
  return { canvas, close, plugin, pluginTitle, chat, standalone };
}
