import { useEffect, useRef, useState, type ContextType } from "react";
import { createPortal } from "react-dom";
import { webAppRpc, type webAppView, type Widget } from "agent-team-wire/protocol/plugin";
import { webAppFramePath } from "agent-team-wire/protocol/web-app-frame";
import type { z } from "zod";
import { subscribeColorMode } from "../ui/colorMode";
import { ConfirmDialog } from "../workspace/dialogs";
import type { PluginContext } from "./PluginView";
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

function readTheme(frame: HTMLIFrameElement) {
  const css = getComputedStyle(frame);
  const color = (...properties: string[]) =>
    properties.map((name) => css.getPropertyValue(name).trim()).find(Boolean) ?? "";
  return {
    mode: css.colorScheme === "light" ? "light" : "dark",
    tokens: {
      background: color("--bg", "--bg-canvas", "--bg-primary"),
      surface: color("--pane", "--bg-surface", "--bg-secondary"),
      text: color("--ink", "--text-primary") || css.color,
      muted: color("--mute", "--text-muted"),
      accent: color("--accent"),
      border: color("--rule", "--border"),
      danger: color("--danger", "--err", "--error"),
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
  const online = gateway?.workspaceId === workspaceId;
  const send = gateway?.send;
  const app = gateway?.webApp;
  const bundle =
    app && workspaceId === app.workspaceId && widget.id === app.widgetId && widget.hash === app.hash
      ? app.bundle
      : undefined;
  const hasBundle = bundle !== undefined;
  const frame = useRef<HTMLIFrameElement>(null);
  const [documentSource] = useState(webAppDocument);
  const port = useRef<MessagePort | null>(null);
  const started = useRef(false);
  const pending = useRef<{ id: number; actionId: string } | undefined>(undefined);
  const actionIds = useRef(new Map<string, string>());
  const latest = useRef({ widget, ui, gateway, onChat });
  latest.current = { widget, ui, gateway, onChat };
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const confirming = useRef(false);
  const actionReply = gateway?.actionReply;
  const patch = { revision: widget.revision, data: ui.data ?? null, actionId: widget.lastActionId };
  const latestPatch = useRef(patch);
  latestPatch.current = patch;

  useEffect(() => {
    if (online && !bundle)
      send?.({ type: "plugin_web_app", workspaceId, widgetId: widget.id, hash: widget.hash });
  }, [online, workspaceId, widget.id, widget.hash, bundle, send]);

  function reply(id: number, error?: string, value?: unknown) {
    port.current?.postMessage(JSON.stringify({ type: "reply", id, error, value }));
  }

  useEffect(() => {
    if (!actionReply || actionReply.workspaceId !== workspaceId) return;
    const waiting = pending.current;
    if (waiting?.actionId !== actionReply.actionId) return;
    pending.current = undefined;
    if (actionReply.type === "widget_action_error") reply(waiting.id, actionReply.message);
    else reply(waiting.id, undefined, actionReply.value);
  }, [actionReply, workspaceId]);

  useEffect(() => {
    if (started.current)
      port.current?.postMessage(JSON.stringify({ type: "patch", value: latestPatch.current }));
  }, [widget.revision, widget.lastActionId, ui.data]);

  useEffect(() => {
    const update = () => {
      if (frame.current && started.current)
        port.current?.postMessage(
          JSON.stringify({ type: "theme", value: readTheme(frame.current) }),
        );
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
      port.current?.close();
      port.current = null;
      started.current = false;
      pending.current = undefined;
      confirming.current = false;
    },
    [hasBundle, workspaceId],
  );

  function perform(request: Rpc, confirmed?: true) {
    const current = latest.current;
    const context = current.gateway;
    const ws = context?.workspaceId;
    if (!context || !ws) return reply(request.id, "Workspace is offline");
    if (request.method === "sendChat") {
      const [text] = request.args;
      const sendChat = context.sendChat;
      if (!sendChat) return reply(request.id, "Chat is unavailable");
      void sendChat(text, !!confirmed).then(
        (ok) => {
          reply(request.id, ok ? undefined : "Chat is unavailable");
          if (ok && !confirmed) current.onChat?.();
        },
        () => reply(request.id, "Chat is unavailable"),
      );
      return;
    }
    if (pending.current) return reply(request.id, "An action is already running");
    const [nodeId, value] = request.args;
    const { id: widgetId, revision } = current.widget;
    const key = JSON.stringify([revision, nodeId, value]);
    let actionId = actionIds.current.get(key);
    if (!actionId) {
      actionId = crypto.randomUUID();
      if (actionIds.current.size >= 32) actionIds.current.clear();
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
    )
      return reply(request.id, "Workspace is offline");
    pending.current = { id: request.id, actionId };
    setTimeout(() => {
      if (pending.current?.id !== request.id || pending.current.actionId !== actionId) return;
      pending.current = undefined;
      reply(request.id, "Action result unavailable");
    }, 65_000);
  }

  function open() {
    const element = frame.current;
    if (!bundle || !element?.contentWindow) return;
    port.current?.close();
    started.current = false;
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
      if (data === '{"type":"ready"}') {
        if (started.current) return;
        started.current = true;
        channel.port1.postMessage(
          JSON.stringify({ bundle, patch: latestPatch.current, theme: readTheme(element) }),
        );
        return;
      }
      const request = webAppRpc.safeParse(input).data;
      if (!request) return;
      const current = latest.current;
      if (confirming.current || pending.current) return reply(request.id, "Host is busy");
      let title: string;
      let body: string | undefined;
      if (request.method === "call") {
        const action = current.ui.actions.find(({ id }) => id === request.args[0]);
        if (!action) return reply(request.id, "Unknown web app action");
        title = action.id;
        body = action.confirm;
      } else if (request.method === "sendChat") {
        if (!current.gateway?.sendChat) return reply(request.id, "Chat is unavailable");
        title = "Send to chat";
        body = request.args[1]?.send ? request.args[0] : undefined;
      } else {
        return reply(request.id, "Network fetch unavailable");
      }
      if (body) {
        confirming.current = true;
        setConfirmation({ request, title, body });
      } else perform(request);
    };
    element.contentWindow.postMessage({ type: "yoke-web-app", document: documentSource }, "*", [
      channel.port2,
    ]);
  }

  if (!bundle) return <p role="status">{online ? "Loading web app…" : "Web app unavailable"}</p>;
  return (
    <>
      <iframe
        ref={frame}
        className="plugin-web-app"
        title={ui.viewId}
        src={import.meta.env.BASE_URL + webAppFramePath.slice(1)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onLoad={open}
      />
      {confirmation &&
        createPortal(
          <ConfirmDialog
            title={confirmation.title}
            body={confirmation.body}
            confirmLabel="Confirm"
            onClose={() => {
              confirming.current = false;
              reply(confirmation.request.id, "Request canceled");
              setConfirmation(undefined);
            }}
            onConfirm={() => {
              confirming.current = false;
              setConfirmation(undefined);
              perform(confirmation.request, true);
            }}
          />,
          document.body,
        )}
    </>
  );
}
