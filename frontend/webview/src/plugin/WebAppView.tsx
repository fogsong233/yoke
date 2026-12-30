import { t as uiText, useLocale } from "../i18n";
import { useCallback, useEffect, useRef, useState, type ContextType } from "react";
import { createPortal } from "react-dom";
import { webAppRpc, type webAppView, type Widget } from "yoke-wire/protocol/plugin";
import { webAppFramePath } from "yoke-wire/protocol/web-app-frame";
import type { z } from "zod";
import { subscribeColorMode } from "../ui/colorMode";
import { ConfirmDialog } from "../workspace/dialogs";
import type { PluginContext, PluginReplyEvent } from "./PluginView";
import html from "./sandbox/yoke-plugin/index.html?raw";
import runtime from "./sandbox/yoke-plugin/runtime.js?raw";

function webAppDocument() {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return html.replaceAll("YOKE_NONCE", nonce).replace("/* YOKE_RUNTIME */", () => runtime);
}

type Rpc = z.infer<typeof webAppRpc>;
type Confirmation = { request: Rpc; title: string; body: string };
type PendingEntry = { rpcId: number; timer: ReturnType<typeof setTimeout> };

const maxConcurrentRequests = 16;

export function readWebAppTheme(element: HTMLElement) {
  const css = getComputedStyle(element);
  const rootCss = getComputedStyle(document.documentElement);
  const color = (...properties: string[]) =>
    properties
      .map((name) => css.getPropertyValue(name).trim() || rootCss.getPropertyValue(name).trim())
      .find(Boolean) ?? "";
  const explicitTheme = document.documentElement.dataset.theme;
  const mode =
    explicitTheme === "light" || (explicitTheme !== "dark" && css.colorScheme === "light")
      ? "light"
      : "dark";
  return {
    mode,
    tokens: {
      background: color("--bg-canvas", "--bg-primary", "--bg"),
      surface: color("--bg-surface", "--bg-secondary", "--pane"),
      surface2: color("--bg-surface-2", "--bg-tertiary", "--soft"),
      text: color("--text-primary", "--ink") || css.color,
      secondary: color("--text-secondary", "--strong"),
      muted: color("--text-muted", "--mute"),
      border: color("--border-subtle", "--border", "--rule"),
      accent: color("--accent-solid", "--accent"),
      ok: color("--ok", "--success"),
      danger: color("--err", "--error", "--danger"),
      warn: color("--warn", "--warning"),
    },
  };
}

export function WebAppView({
  workspaceId,
  widget,
  ui,
  gateway,
  onChat,
}: {
  workspaceId: string;
  widget: Widget;
  ui: z.infer<typeof webAppView>;
  gateway: ContextType<typeof PluginContext>;
  onChat?: () => void;
}) {
  useLocale();
  const online = gateway?.workspaceId === workspaceId;
  const send = gateway?.send;
  const subscribeReply = gateway?.subscribeReply;
  const app = gateway?.webApp;
  const bundle =
    app && workspaceId === app.workspaceId && widget.id === app.widgetId && widget.hash === app.hash
      ? app.bundle
      : undefined;
  const hasBundle = bundle !== undefined;
  const frame = useRef<HTMLIFrameElement>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [documentSource, setDocumentSource] = useState(webAppDocument);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [confirmQueue, setConfirmQueue] = useState<Confirmation[]>([]);
  const port = useRef<MessagePort | null>(null);
  const started = useRef(false);
  const pendingActions = useRef(new Map<string, PendingEntry>());
  const pendingFetches = useRef(new Map<string, PendingEntry>());
  const actionIds = useRef(new Map<string, string>());
  const latest = useRef({ widget, ui, gateway, onChat });
  latest.current = { widget, ui, gateway, onChat };
  const actionReply = gateway?.actionReply;
  const fetchReply = gateway?.fetchReply;
  const patch = { revision: widget.revision, data: ui.data ?? null, actionId: widget.lastActionId };
  const latestPatch = useRef(patch);
  latestPatch.current = patch;

  const requestBundle = useCallback(() => {
    if (online) {
      send?.({ type: "plugin_web_app", workspaceId, widgetId: widget.id, hash: widget.hash });
    } else {
      gateway?.refresh?.();
    }
  }, [online, send, workspaceId, widget.id, widget.hash, gateway]);

  useEffect(() => {
    if (online && !bundle) {
      send?.({ type: "plugin_web_app", workspaceId, widgetId: widget.id, hash: widget.hash });
    }
  }, [online, workspaceId, widget.id, widget.hash, bundle, send]);

  const reply = useCallback((id: number, error?: string, value?: unknown) => {
    port.current?.postMessage(JSON.stringify({ type: "reply", id, error, value }));
  }, []);

  const clearPending = useCallback(
    (reason?: string) => {
      for (const entry of pendingActions.current.values()) {
        clearTimeout(entry.timer);
        if (reason) reply(entry.rpcId, reason);
      }
      pendingActions.current.clear();
      for (const entry of pendingFetches.current.values()) {
        clearTimeout(entry.timer);
        if (reason) reply(entry.rpcId, reason);
      }
      pendingFetches.current.clear();
    },
    [reply],
  );

  const handleReplyEvent = useCallback(
    (event: PluginReplyEvent) => {
      if (event.workspaceId !== workspaceId) return;
      if (event.type === "widget_action_reply" || event.type === "widget_action_error") {
        const waiting = pendingActions.current.get(event.actionId);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        pendingActions.current.delete(event.actionId);
        if (event.type === "widget_action_error") reply(waiting.rpcId, event.message);
        else reply(waiting.rpcId, undefined, event.value);
      } else if (event.type === "plugin_fetch_reply" || event.type === "plugin_fetch_error") {
        const waiting = pendingFetches.current.get(event.requestId);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        pendingFetches.current.delete(event.requestId);
        if (event.type === "plugin_fetch_error") reply(waiting.rpcId, event.message);
        else reply(waiting.rpcId, undefined, event.response);
      }
    },
    [workspaceId, reply],
  );

  useEffect(() => {
    if (!subscribeReply) return;
    return subscribeReply(handleReplyEvent);
  }, [subscribeReply, handleReplyEvent]);

  // Fallback for direct context prop injection (e.g. unit tests without subscribeReply)
  useEffect(() => {
    if (actionReply) handleReplyEvent(actionReply);
  }, [actionReply, handleReplyEvent]);

  useEffect(() => {
    if (fetchReply) handleReplyEvent(fetchReply);
  }, [fetchReply, handleReplyEvent]);

  useEffect(() => {
    if (started.current) {
      port.current?.postMessage(JSON.stringify({ type: "patch", value: latestPatch.current }));
    }
  }, [widget.revision, widget.lastActionId, ui.data]);

  useEffect(() => {
    const update = () => {
      if (frame.current && started.current) {
        port.current?.postMessage(
          JSON.stringify({ type: "theme", value: readWebAppTheme(frame.current) }),
        );
      }
    };
    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    scheme?.addEventListener("change", update);
    const unsubscribe = subscribeColorMode(update);
    return () => {
      scheme?.removeEventListener("change", update);
      unsubscribe();
    };
  }, []);

  useEffect(
    () => () => {
      clearPending();
      port.current?.close();
      port.current = null;
      started.current = false;
    },
    [hasBundle, workspaceId, reloadNonce, clearPending],
  );

  const reloadView = useCallback(() => {
    clearPending(uiText("viewReloaded"));
    setRuntimeError(null);
    setConfirmQueue([]);
    setDocumentSource(webAppDocument());
    setReloadNonce((n) => n + 1);
  }, [clearPending]);

  function perform(request: Rpc, confirmed?: true) {
    const current = latest.current;
    const context = current.gateway;
    const ws = context?.workspaceId;
    if (!context || !ws) return reply(request.id, uiText("workspaceIsOffline"));

    if (request.method === "sendChat") {
      const [text] = request.args;
      const sendChat = context.sendChat;
      if (!sendChat) return reply(request.id, uiText("chatIsUnavailable"));
      void sendChat(text, !!confirmed).then(
        (ok) => {
          reply(request.id, ok ? undefined : uiText("chatIsUnavailable"));
          if (ok && !confirmed) current.onChat?.();
        },
        () => reply(request.id, uiText("chatIsUnavailable")),
      );
      return;
    }

    if (pendingActions.current.size + pendingFetches.current.size >= maxConcurrentRequests) {
      return reply(request.id, uiText("tooManyConcurrentRequests"));
    }

    if (request.method === "fetch") {
      const [url, init] = request.args;
      const allowOrigins = current.ui.allowOrigins ?? [];
      if (!allowOrigins.length) {
        return reply(request.id, uiText("externalNetworkAccessIsNotEnabledFor"));
      }
      const requestId = crypto.randomUUID();
      if (
        !context.send({
          type: "plugin_fetch",
          workspaceId: ws,
          widgetId: current.widget.id,
          hash: current.widget.hash,
          requestId,
          url,
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
        })
      ) {
        return reply(request.id, uiText("workspaceIsOffline"));
      }
      const timer = setTimeout(() => {
        if (!pendingFetches.current.delete(requestId)) return;
        reply(request.id, uiText("networkRequestTimedOut"));
      }, 20_000);
      pendingFetches.current.set(requestId, { rpcId: request.id, timer });
      return;
    }

    const [nodeId, value] = request.args;
    const { id: widgetId, revision } = current.widget;
    const key = JSON.stringify([revision, nodeId, value]);
    let actionId = actionIds.current.get(key);
    // Avoid reusing an already in-flight actionId for concurrent identical calls;
    // reuse only after completion for revision-scoped idempotency.
    if (!actionId || pendingActions.current.has(actionId)) {
      actionId = crypto.randomUUID();
      if (actionIds.current.size >= 64) actionIds.current.clear();
      actionIds.current.set(key, actionId);
    }
    if (
      !context.send({
        type: "widget_action",
        workspaceId: ws,
        widgetId,
        revision,
        actionId,
        nodeId,
        value,
        confirmed,
      })
    ) {
      return reply(request.id, uiText("workspaceIsOffline"));
    }
    const timer = setTimeout(() => {
      if (!pendingActions.current.delete(actionId)) return;
      reply(request.id, uiText("actionResultUnavailable"));
    }, 65_000);
    pendingActions.current.set(actionId, { rpcId: request.id, timer });
  }

  function open() {
    const element = frame.current;
    if (!bundle || !element?.contentWindow) return;
    clearPending();
    port.current?.close();
    started.current = false;
    setRuntimeError(null);
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data !== "string" || data.length > 140_000) return;
      let input: unknown;
      try {
        input = JSON.parse(data);
      } catch {
        return;
      }
      if (input && typeof input === "object" && "type" in input) {
        const msgType = (input as { type?: unknown }).type;
        if (msgType === "ready") {
          if (started.current) return;
          started.current = true;
          channel.port1.postMessage(
            JSON.stringify({
              bundle,
              patch: latestPatch.current,
              theme: readWebAppTheme(element),
            }),
          );
          return;
        }
        if (msgType === "runtime_error") {
          const message = (input as { message?: unknown }).message;
          setRuntimeError(
            typeof message === "string" && message.trim()
              ? message.slice(0, 300)
              : uiText("webAppScriptError"),
          );
          return;
        }
        if (msgType === "reload") {
          reloadView();
          return;
        }
      }
      const request = webAppRpc.safeParse(input).data;
      if (!request) return;
      const current = latest.current;
      let title: string;
      let body: string | undefined;
      if (request.method === "call") {
        const action = current.ui.actions.find(({ id }) => id === request.args[0]);
        if (!action) return reply(request.id, uiText("unknownWebAppAction"));
        title = action.id;
        body = action.confirm;
      } else if (request.method === "fetch") {
        perform(request);
        return;
      } else {
        if (!current.gateway?.sendChat) return reply(request.id, uiText("chatIsUnavailable"));
        title = uiText("sendToChat");
        body = request.args[1]?.send ? request.args[0] : undefined;
      }
      if (body) {
        setConfirmQueue((prev) => [...prev, { request, title, body }]);
      } else {
        perform(request);
      }
    };
    element.contentWindow.postMessage({ type: "yoke-web-app", document: documentSource }, "*", [
      channel.port2,
    ]);
  }

  if (!bundle) {
    return (
      <div className="plugin-state-shell">
        <div className="plugin-state-card" role="status">
          {online && <span className="plugin-spinner" aria-hidden="true" />}
          <span className="plugin-state-title">
            {online ? uiText("loadingWebApp") : uiText("webAppUnavailable")}
          </span>
          {!online && (
            <button type="button" className="plugin-btn" onClick={requestBundle}>
              {uiText("retry")}
            </button>
          )}
        </div>
      </div>
    );
  }

  const activeConfirmation = confirmQueue[0];

  return (
    <div className="plugin-web-app-host">
      {runtimeError && (
        <div className="plugin-runtime-banner" role="alert">
          <span className="plugin-runtime-banner-text">{runtimeError}</span>
          <div className="plugin-runtime-banner-actions">
            <button type="button" className="plugin-btn" onClick={reloadView}>
              {uiText("reload")}
            </button>
            <button
              type="button"
              className="plugin-btn plugin-btn-ghost"
              onClick={() => setRuntimeError(null)}
            >
              {uiText("dismiss")}
            </button>
          </div>
        </div>
      )}
      <iframe
        key={reloadNonce}
        ref={frame}
        className="plugin-web-app"
        title={ui.viewId}
        src={import.meta.env.BASE_URL + webAppFramePath.slice(1)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onLoad={open}
      />
      {activeConfirmation &&
        createPortal(
          <ConfirmDialog
            title={activeConfirmation.title}
            body={activeConfirmation.body}
            confirmLabel="Confirm"
            onClose={() => {
              reply(activeConfirmation.request.id, "Request canceled");
              setConfirmQueue((prev) => prev.slice(1));
            }}
            onConfirm={() => {
              const target = activeConfirmation.request;
              setConfirmQueue((prev) => prev.slice(1));
              perform(target, true);
            }}
          />,
          document.body,
        )}
    </div>
  );
}
