import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { z } from "zod";
import type {
  pluginClientRequest,
  pluginState,
  widgetActionReply,
  UiNode,
  WebAppResponse,
  Widget,
} from "agent-team-wire/protocol/plugin";
import { MdBlock } from "../chat/markdown";
import { Icon } from "../panels/Icon";
import type { Message, Workspace } from "../state/useServer";
import { ConfirmDialog } from "../workspace/dialogs";
import { WebAppView } from "./WebAppView";
import "./plugin.css";

type Request = z.infer<typeof pluginClientRequest>;
type State = z.infer<typeof pluginState>;
type Json = z.infer<ReturnType<typeof import("zod").z.json>>;
type Send = (request: Request) => boolean;

export const PluginContext = createContext<{
  workspaceId?: string;
  send: Send;
  webApp?: WebAppResponse;
  actionReply?: z.infer<typeof widgetActionReply>;
  sendChat?: (text: string, send: boolean) => Promise<boolean>;
} | null>(null);

export function usePluginPresentation(workspace?: Workspace) {
  const binding = workspace?.view;
  const identity = binding && JSON.stringify([workspace.id, binding.viewId, binding.mode]);
  const [selection, setSelection] = useState<{ identity: string; chat: boolean }>();
  useEffect(() => setSelection(undefined), [identity]);
  const launcher = binding?.mode === "launcher";
  const standalone = binding?.mode === "standalone";
  const chat = selection?.identity === identity ? selection?.chat : undefined;
  const mode =
    !binding || (launcher ? chat !== false : !standalone && chat) ? "chat" : binding.mode;
  return {
    mode,
    launcher,
    standalone,
    fullPage: mode === "standalone",
    switchable: binding?.mode === "fullscreen" || binding?.mode === "split",
    toggle: (showChat: boolean) => {
      if (identity && !standalone) setSelection({ identity, chat: showChat });
    },
  };
}

export function pluginViewTitle(state?: State, workspace?: Workspace) {
  const id = workspace?.view?.viewId;
  if (!id) return "View";
  return state?.summary.plugin?.views.find((v) => v.id === id)?.title ?? id;
}

export function PluginPageHeader({
  title,
  onBack,
  onOpenDrawer,
}: {
  title: string;
  onBack?: () => void;
  onOpenDrawer?: () => void;
}) {
  return (
    <header className="plugin-page-header">
      {onBack && (
        <button type="button" onClick={onBack}>
          <Icon name="back" /> Back to chat
        </button>
      )}
      {onOpenDrawer && (
        <button type="button" onClick={onOpenDrawer} aria-label="Open workspaces">
          <Icon name="menu" />
        </button>
      )}
      <span className="plugin-page-title" title={title}>
        {title}
      </span>
    </header>
  );
}

export function ViewToggle({ chat, toggle }: { chat: boolean; toggle: (chat: boolean) => void }) {
  return (
    <div className="plugin-switch" role="group" aria-label="Workspace presentation">
      <button type="button" aria-pressed={!chat} onClick={() => toggle(false)}>
        View
      </button>
      <button type="button" aria-pressed={chat} onClick={() => toggle(true)}>
        Chat
      </button>
    </div>
  );
}

export function PluginProbes({
  state,
  send,
  online,
}: {
  state?: State;
  send: Send;
  online: boolean;
}) {
  const probes = state?.summary.plugin?.probes;
  if (!state || !probes?.length) return null;
  return (
    <div className="plugin-probes" aria-label="Service health">
      {probes.map((probe) => {
        const status = online ? probe.status : "unknown";
        return (
          <button
            key={probe.id}
            type="button"
            className="plugin-probe"
            data-status={status}
            title={(probe.label ?? probe.id) + " · " + status}
            aria-label={(probe.label ?? probe.id) + " · " + status + " · Check now"}
            disabled={!online}
            onClick={() =>
              send({ type: "plugin_state", workspaceId: state.workspaceId, probe: true })
            }
          >
            <span aria-hidden="true" />
            {probe.label ?? probe.id}
          </button>
        );
      })}
    </div>
  );
}

export function PluginApprovals({
  state,
  send,
  online,
}: {
  state?: State;
  send: Send;
  online: boolean;
}) {
  const cards = state?.approvals.filter((card) => card.state === "pending");
  if (!state || !cards?.length) return null;
  return (
    <div className="plugin-approvals">
      {cards.map((card) => (
        <details key={card.id} className="plugin-card" open>
          <summary>Plugin approval</summary>
          <p className="plugin-hash">
            <strong>SHA-256</strong> <code>{card.hash}</code>
          </p>
          {card.base && (
            <p className="plugin-hash">
              <strong>Previous SHA-256</strong> <code>{card.base}</code>
            </p>
          )}
          <ul>
            {card.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <div className="plugin-diff-list">
            {card.files.map((file) => (
              <details key={file.path}>
                <summary>{file.path}</summary>
                {file.before && <code className="plugin-hash">− {file.before}</code>}
                {file.after && <code className="plugin-hash">+ {file.after}</code>}
                {file.diff && <Diff text={file.diff} />}
              </details>
            ))}
          </div>
          <div className="plugin-actions">
            {(["reject", "approve"] as const).map((decision) => (
              <button
                key={decision}
                type="button"
                disabled={!online}
                onClick={() =>
                  send({
                    type: "plugin_decide",
                    workspaceId: state.workspaceId,
                    id: card.id,
                    hash: card.hash,
                    decision,
                  })
                }
              >
                {decision === "approve" ? "Approve" : "Reject"}
              </button>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

export function PluginTriggers({
  state,
  online,
  send,
}: {
  state?: State;
  online: boolean;
  send: Send;
}) {
  const triggers = state?.summary.plugin?.triggerStates;
  const hash = state?.summary.hash;
  if (!state || !hash || !triggers?.length) return null;
  return (
    <details className="plugin-triggers plugin-card">
      <summary>Triggers ({triggers.length})</summary>
      {triggers.map((trigger) => {
        const gate = trigger.lastGate;
        const worker = trigger.lastWorker;
        const request = (operation: "enable" | "disable" | "test") =>
          send({
            type: "plugin_trigger",
            workspaceId: state.workspaceId,
            hash,
            triggerId: trigger.id,
            operation,
          });
        return (
          <div key={trigger.id} className="plugin-trigger">
            <strong>{trigger.label ?? trigger.id}</strong>
            <span>
              {trigger.type.replaceAll("_", " ")} · {trigger.enabled ? "Enabled" : "Disabled"}
              {trigger.running > 0 && " · " + trigger.running + " running"}
              {!!trigger.cooldownUntil && trigger.cooldownUntil > Date.now() && " · Cooling down"}
            </span>
            {gate && (
              <span>
                {gate.dryRun ? "Dry run" : "Gate"} · {gate.outcome} ·{" "}
                {new Date(gate.at).toLocaleString()}
                {gate.summary && " · " + gate.summary}
              </span>
            )}
            {worker && <span>Worker · {worker.outcome}</span>}
            <div className="plugin-actions">
              <button
                type="button"
                disabled={!online}
                onClick={() => request(trigger.enabled ? "disable" : "enable")}
              >
                {trigger.enabled ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                disabled={!online || trigger.running > 0}
                onClick={() => request("test")}
              >
                Test gate
              </button>
            </div>
          </div>
        );
      })}
    </details>
  );
}

export function PluginWorkspace({
  state,
  workspaceId,
  onChat,
  messages,
}: {
  state?: State;
  workspaceId: string;
  onChat?: () => void;
  messages?: readonly Message[];
}) {
  const gateway = useContext(PluginContext);
  const page = state?.workspaceId === workspaceId ? state : undefined;
  const widget = page?.view;
  const key = widget && JSON.stringify([workspaceId, widget.id, widget.hash]);
  const transcript = onChat && (
    <section aria-label="Recent conversation" className="plugin-chat-embed">
      {(messages ?? [])
        .filter((m) => m.kind !== "system" && m.content.trim())
        .slice(-5)
        .map((m) => (
          <article key={m.id}>
            <strong>{m.kind === "user" ? "You" : "Assistant"}</strong>
            <MdBlock>{m.content.slice(0, 600)}</MdBlock>
          </article>
        ))}
      <button type="button" onClick={onChat}>
        Open chat
      </button>
    </section>
  );
  return (
    <section
      className="plugin-workspace-view"
      data-web-app={widget?.ui.kind === "web_app" ? "" : undefined}
      aria-label="Workspace view"
    >
      {widget ? (
        widget.ui.kind === "web_app" ? (
          <WebAppView
            key={key}
            workspaceId={workspaceId}
            widget={widget}
            ui={widget.ui}
            gateway={gateway}
            onChat={onChat}
          />
        ) : (
          <PluginWidget key={key} widget={widget} chat={transcript} />
        )
      ) : (
        <p role="status">{page ? "View unavailable" : "Loading view…"}</p>
      )}
    </section>
  );
}

export function PluginMessage({
  message,
  quote,
}: {
  message: Message;
  quote?: (message: Message) => void;
}) {
  return (
    <section className="plugin-card plugin-message">
      {message.content && <MdBlock>{message.content}</MdBlock>}
      {message.widget && <PluginWidget widget={message.widget} />}
      {quote && !message.widget?.preview && (
        <button type="button" onClick={() => quote(message)}>
          Quote
        </button>
      )}
    </section>
  );
}

type ActionNode = Extract<UiNode, { action: string }>;
type Act = (node: ActionNode, value?: Json) => void;

export function PluginWidget({ widget, chat }: { widget: Widget; chat?: ReactNode }) {
  const context = useContext(PluginContext);
  const [confirmation, setConfirmation] = useState<{ node: ActionNode; value?: Json }>();
  const actionIds = useRef(new Map<string, string>());
  if (widget.ui.kind !== "ui") return null;
  const submit = (node: ActionNode, value?: Json, confirmed?: true) => {
    if (!context?.workspaceId || widget.preview) return;
    const key = JSON.stringify([widget.id, widget.revision, node.id, value]);
    let actionId = actionIds.current.get(key);
    if (!actionId) {
      actionId = crypto.randomUUID();
      if (actionIds.current.size >= 64) actionIds.current.clear();
      actionIds.current.set(key, actionId);
    }
    context.send({
      type: "widget_action",
      workspaceId: context.workspaceId,
      widgetId: widget.id,
      nodeId: node.id,
      actionId,
      revision: widget.revision,
      value,
      confirmed,
    });
  };
  return (
    <div className="plugin-widget">
      {widget.preview && <strong className="plugin-preview">PREVIEW</strong>}
      <Node
        node={widget.ui.tree}
        disabled={!!widget.preview || !context?.workspaceId}
        chat={chat}
        act={(node, value) =>
          node.confirm ? setConfirmation({ node, value }) : submit(node, value)
        }
      />
      {confirmation &&
        createPortal(
          <ConfirmDialog
            title={confirmation.node.label}
            body={confirmation.node.confirm ?? ""}
            confirmLabel="Confirm"
            onClose={() => setConfirmation(undefined)}
            onConfirm={() => {
              submit(confirmation.node, confirmation.value, true);
              setConfirmation(undefined);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

type NodeProps = { node: UiNode; act: Act; disabled: boolean; chat?: ReactNode };

function Node({ node, ...props }: NodeProps): ReactNode {
  const children = (items: UiNode[]) =>
    items.map((child) => <Node key={child.id} node={child} {...props} />);
  const { act, disabled, chat } = props;
  switch (node.type) {
    case "page":
    case "column":
    case "row":
    case "grid":
    case "card":
    case "scroll":
      return (
        <section
          className={"plugin-layout plugin-" + node.type}
          style={
            node.type === "grid"
              ? { gridTemplateColumns: "repeat(" + (node.columns ?? 2) + ", minmax(0,1fr))" }
              : undefined
          }
        >
          {node.title && <h3>{node.title}</h3>}
          {children(node.children)}
        </section>
      );
    case "tabs":
      return (
        <Tabs
          labels={node.tabs.map((tab) => tab.label)}
          body={(index) => children(node.tabs[index]?.children ?? [])}
        />
      );
    case "chat_embed":
      return chat;
    case "kv":
      return (
        <dl className="plugin-kv">
          {node.items.map(({ label, value }, i) => (
            <div key={i}>
              <dt>{label}</dt>
              <dd>{String(value ?? "—")}</dd>
            </div>
          ))}
        </dl>
      );
    case "table":
      return (
        <div className="plugin-table">
          <table>
            <thead>
              <tr>
                {node.columns.map((c, i) => (
                  <th key={i} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((c, j) => (
                    <td key={j}>{String(c ?? "—")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "chart":
      return <Chart node={node} />;
    case "log_stream":
      return (
        <pre className="plugin-logs" aria-label="Logs">
          {node.lines.join("\n")}
        </pre>
      );
    case "markdown":
      return <MdBlock>{node.text}</MdBlock>;
    case "diff":
      return <Diff text={node.text} />;
    case "button":
      return (
        <button type="button" disabled={disabled} onClick={() => act(node)}>
          {node.label}
        </button>
      );
    case "toggle":
      return (
        <label className="plugin-control">
          <input
            type="checkbox"
            checked={node.checked}
            disabled={disabled}
            onChange={(e) => act(node, e.currentTarget.checked)}
          />
          {node.label}
        </label>
      );
    case "select":
      return (
        <label className="plugin-control">
          {node.label}
          <select
            value={node.selected ?? ""}
            disabled={disabled}
            onChange={(e) => act(node, e.currentTarget.value)}
          >
            <option value="" disabled>
              Select
            </option>
            {node.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      );
    case "form":
      return (
        <form
          className="plugin-form"
          key={JSON.stringify(node.fields)}
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            act(
              node,
              Object.fromEntries(
                node.fields.map((f) => {
                  const value = values.get(f.name);
                  const text = typeof value === "string" ? value : "";
                  return [
                    f.name,
                    f.type === "toggle"
                      ? value !== null
                      : f.type === "number"
                        ? text
                          ? Number(text)
                          : null
                        : text,
                  ];
                }),
              ),
            );
          }}
        >
          <fieldset disabled={disabled}>
            <legend>{node.label}</legend>
            {node.fields.map((field) => (
              <label key={field.name} className="plugin-control">
                {field.label}
                {field.type === "select" ? (
                  <select name={field.name} defaultValue={String(field.value ?? "")}>
                    {(field.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === "toggle" ? (
                  <input type="checkbox" name={field.name} defaultChecked={field.value === true} />
                ) : (
                  <input
                    type={field.type}
                    name={field.name}
                    defaultValue={String(field.value ?? "")}
                  />
                )}
              </label>
            ))}
            <button type="submit">{node.submit ?? "Submit"}</button>
          </fieldset>
        </form>
      );
  }
}

function Tabs({ labels, body }: { labels: string[]; body: (index: number) => ReactNode }) {
  const [selected, choose] = useState(0);
  const index = selected < labels.length ? selected : 0;
  return (
    <div className="plugin-tabs">
      <div className="plugin-switch" role="group" aria-label="View sections">
        {labels.map((label, i) => (
          <button type="button" key={i} aria-pressed={index === i} onClick={() => choose(i)}>
            {label}
          </button>
        ))}
      </div>
      {body(index)}
    </div>
  );
}

function Diff({ text }: { text: string }) {
  return (
    <pre className="plugin-diff" aria-label="Diff">
      {text.split("\n").map((line, i) => (
        <span
          key={i}
          data-line={line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : undefined}
        >
          {line}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

const colors = [
  "var(--accent, #5280eb)",
  "#4e956f",
  "#b0754a",
  "#9172c7",
  "#ce707c",
  "#398ea9",
  "#82914f",
  "#a87996",
];

function Chart({ node }: { node: Extract<UiNode, { type: "chart" }> }) {
  const { data } = node;
  const width = 440,
    height = 165,
    inset = 16;
  const values =
    data.chart === "candlestick"
      ? data.candles.flatMap(([, o, h, l, c]) => [o, h, l, c])
      : data.series.flatMap((s) => s.points.map(([, y]) => y));
  if (!values.length) return <p>No chart data</p>;
  const names = [
    ...new Set(
      data.chart === "candlestick"
        ? data.candles.map(([x]) => x)
        : data.series.flatMap((s) => s.points.map(([x]) => x)),
    ),
  ];
  const zero = data.chart === "bar" || data.chart === "area";
  const low = Math.min(...values, ...(zero ? [0] : []));
  const high = Math.max(...values, ...(zero ? [0] : []));
  const range = high - low || 1;
  const step = (width - 2 * inset) / names.length;
  const indices = new Map(names.map((label, i) => [label, i]));
  const x = (label: string) => inset + ((indices.get(label) ?? 0) + 0.5) * step;
  const y = (value: number) => height - inset - ((value - low) / range) * (height - 2 * inset);
  return (
    <figure className="plugin-chart">
      {node.label && <figcaption>{node.label}</figcaption>}
      <svg
        role="img"
        aria-label={(node.label ?? data.chart) + " chart"}
        viewBox={"0 0 " + width + " " + height}
      >
        {[low, (low + high) / 2, high].map((value, i) => (
          <line
            key={i}
            x1={inset}
            x2={width - inset}
            y1={y(value)}
            y2={y(value)}
            stroke="currentColor"
            opacity={0.15}
          />
        ))}
        {data.chart === "candlestick"
          ? data.candles.map(([label, open, max, min, close], i) => (
              <g key={i} stroke={close >= open ? "#4e956f" : "#ce707c"}>
                <title>
                  {label} · O {open} H {max} L {min} C {close}
                </title>
                <line x1={x(label)} x2={x(label)} y1={y(max)} y2={y(min)} />
                <rect
                  x={x(label) - step * 0.25}
                  width={step * 0.5}
                  y={Math.min(y(open), y(close))}
                  height={Math.max(1, Math.abs(y(open) - y(close)))}
                  fill="currentColor"
                />
              </g>
            ))
          : data.series.map((series, i) => {
              const color = colors[i];
              const points = series.points.map(([label, value]) => x(label) + "," + y(value));
              if (!points.length) return null;
              const first = series.points[0][0],
                last = series.points[series.points.length - 1][0];
              const bar = (step * 0.8) / data.series.length;
              return data.chart === "bar" ? (
                <g key={i} fill={color}>
                  {series.points.map(([label, value], j) => (
                    <rect
                      key={j}
                      x={x(label) - step * 0.4 + i * bar}
                      width={bar}
                      y={Math.min(y(0), y(value))}
                      height={Math.max(1, Math.abs(y(value) - y(0)))}
                    >
                      <title>
                        {label} · {series.label} {value}
                      </title>
                    </rect>
                  ))}
                </g>
              ) : (
                <g key={i}>
                  {data.chart === "area" && (
                    <polygon
                      points={[x(first) + "," + y(0), ...points, x(last) + "," + y(0)].join(" ")}
                      fill={color}
                      opacity={0.22}
                    />
                  )}
                  <polyline points={points.join(" ")} fill="none" stroke={color} strokeWidth="2" />
                </g>
              );
            })}
      </svg>
      {data.chart !== "candlestick" && (
        <div className="plugin-legend">
          {data.series.map(({ label }, i) => (
            <span key={i}>
              <span style={{ color: colors[i] }}>●</span> {label}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}
