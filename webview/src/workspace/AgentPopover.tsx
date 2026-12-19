import { Surface } from "../ui/Surface";
import { ThemeIcon } from "../ui/widgets";
import { ModelMeter } from "../ui/widgets";
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { AgentInfo, ContextUsage, ModelOption, Workspace } from "../state/useServer";
import { AgentAvatar } from "./avatar";
import { EffortSelect, effortOf } from "./EffortSelect";
import { backendOfModel } from "./ModelPicker";
import { agentState, stateLabel } from "./agents";
import { formatTokens, shortModel } from "../format";
import { sessionState } from "../panels/scope";
import { AgentTasks, hasWork, workCount, type TaskActions } from "../panels/SessionTasks";
import { Icon } from "../panels/Icon";
import { PHONE } from "../viewport/viewport";
import { SheetHandle, useSheetDismiss } from "../ui/Sheet";

export interface AgentPopoverActions extends TaskActions {
  onStop: (workspaceId: string) => void;
  onAddAgent: (workspaceId: string) => void;
  onClearContext: (workspaceId: string, agentId: string) => void;
  onRemoveAgent: (workspaceId: string, agentId: string) => void;
  onSetModel: (workspaceId: string, agentId: string, model: string) => void;
  onSetEffort: (workspaceId: string, agentId: string, effort: string) => void;
}

// Floating inspector for the open session's agents and their background work.
// Opened from the header agents chip or by clicking an agent's avatar in chat.
export function AgentPopover({
  expressive,
  session: w,
  connected,
  models,
  onRefreshModels,
  refreshingModels = false,
  actions,
  anchor,
  align,
  initialAgentId = null,
  onSelectAgent,
  onFilterAgent,
  onMessageAgent,
  onClose: close,
}: {
  expressive?: boolean;
  session: Workspace;
  connected: boolean;
  models: ModelOption[];
  onRefreshModels?: () => void;
  refreshingModels?: boolean;
  actions: AgentPopoverActions;
  anchor: HTMLElement | null;
  align: "left" | "right";
  initialAgentId?: string | null;
  onSelectAgent?: (id: string | null) => void;
  onFilterAgent?: (agentId: string | null) => void;
  onMessageAgent?: (agent: AgentInfo) => void;
  onClose: () => void;
}) {
  const [focusId, setFocusId] = useState<string | null>(initialAgentId);
  const chooseAgent = (id: string | null) => {
    setFocusId(id);
    onSelectAgent?.(id);
    startTransition(() => onFilterAgent?.(id));
  };
  const [pos, setPos] = useState<CSSProperties | undefined>(undefined);
  const popRef = useRef<HTMLDivElement>(null);
  const onClose = useSheetDismiss(popRef, close, expressive ?? false);

  useEffect(() => {
    setFocusId(initialAgentId);
  }, [initialAgentId, w.id]);

  // If the focused agent is removed, fall back to showing all agents.
  const activeFocus = focusId && w.agents.some((a) => a.id === focusId) ? focusId : null;
  const shownAgents = activeFocus ? w.agents.filter((a) => a.id === activeFocus) : w.agents;
  const state = sessionState(w);
  const archived = state === "archived";
  const tasks = workCount([w]);

  useEffect(() => {
    if (!expressive) return;
    const tabs = popRef.current?.querySelector<HTMLElement>(".ap-tabs");
    const active = tabs?.querySelector(".ap-tab.active");
    if (!tabs || !active || tabs.scrollWidth <= tabs.clientWidth) return;
    const strip = tabs.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    const offset =
      tab.left < strip.left ? tab.left - strip.left : Math.max(0, tab.right - strip.right);
    if (offset) tabs.scrollLeft += offset;
  }, [activeFocus, expressive]);

  useLayoutEffect(() => {
    const place = () => {
      if (window.matchMedia?.(PHONE).matches) {
        setPos(undefined);
        return;
      }
      const el = anchor;
      if (!el || !el.isConnected) {
        setPos({ top: 56, right: 16 });
        return;
      }
      const rect = el.getBoundingClientRect();
      const margin = 12;
      const gap = 6;
      const width = Math.min(440, window.innerWidth - margin * 2);
      const below = window.innerHeight - rect.bottom - margin;
      const above = rect.top - margin;

      const style: CSSProperties = {};
      if (align === "right") {
        const right = Math.max(margin, window.innerWidth - rect.right);
        style.right = Math.min(right, Math.max(margin, window.innerWidth - width - margin));
      } else {
        const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
        style.left = left;
      }
      if (below >= 260 || below >= above) {
        style.top = Math.max(margin, rect.bottom + gap);
        style.maxHeight = Math.max(160, Math.min(560, below - gap));
      } else {
        style.bottom = Math.max(margin, window.innerHeight - rect.top + gap);
        style.maxHeight = Math.max(160, Math.min(560, above - gap));
      }
      setPos(style);
    };
    const onScroll = (e: Event) => {
      if (window.matchMedia?.(PHONE).matches) return;
      const target = e.target;
      if (target instanceof Node && popRef.current?.contains(target)) return;
      const el = anchor;
      if (!el) return;
      if (
        target !== document &&
        target !== window &&
        !(target instanceof Node && target.contains(el))
      ) {
        return;
      }
      if (!el.isConnected) {
        onClose();
        return;
      }
      const rect = el.getBoundingClientRect();
      const box = target instanceof Element ? target.getBoundingClientRect() : null;
      const topBound = box && box.height > 0 ? Math.max(0, box.top) : 0;
      const bottomBound =
        box && box.height > 0 ? Math.min(window.innerHeight, box.bottom) : window.innerHeight;
      if (rect.bottom <= topBound || rect.top >= bottomBound) {
        onClose();
        return;
      }
      place();
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor, align, w.agents.length, tasks, activeFocus, onClose]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (expressive) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target)) return;
      if (anchor?.contains(target)) return;
      if (target instanceof Element && target.closest(".dialog-overlay")) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector(".dialog-overlay")) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [anchor, expressive, onClose]);

  return (
    <div className="agent-popover-layer">
      <div className="agent-popover-scrim" aria-hidden="true" onClick={onClose} />
      <Surface
        ref={popRef}
        role="dialog"
        aria-label="Session agents"
        className="agent-popover"
        style={pos}
      >
        {expressive && <SheetHandle title="Session activity" close={onClose} />}
        {w.agents.length > 1 && (
          <div className="ap-tabs" role="tablist" aria-label="Filter agents">
            <button
              type="button"
              role="tab"
              aria-selected={activeFocus === null}
              className={`ap-tab${activeFocus === null ? " active" : ""}`}
              onClick={() => chooseAgent(null)}
            >
              All · {w.agents.length}
            </button>
            {w.agents.map((a) => (
              <button
                key={a.id}
                type="button"
                role="tab"
                aria-selected={activeFocus === a.id}
                className={`ap-tab${activeFocus === a.id ? " active" : ""}`}
                onClick={() => chooseAgent(a.id)}
              >
                <AgentAvatar expressive={expressive} agent={a} size={15} workspace={w} />
                <span className="clip" style={{ color: a.color }}>
                  {a.name}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="ap-body">
          {shownAgents.length === 0 ? (
            <div className="ap-none">No agents in this session.</div>
          ) : (
            shownAgents.map((a) => {
              const showTasks = !archived && hasWork(a);
              const bgCount = a.backgroundTasks?.length ?? 0;
              const count = bgCount + (a.wake ? 1 : 0);
              return (
                <section key={a.id} className="ap-agent-section" aria-label={a.name}>
                  <AgentRow
                    expressive={expressive}
                    agent={a}
                    workspace={w}
                    connected={connected}
                    archived={archived}
                    models={models}
                    onClear={() => actions.onClearContext(w.id, a.id)}
                    onRemove={() => actions.onRemoveAgent(w.id, a.id)}
                    onModel={(model) => actions.onSetModel(w.id, a.id, model)}
                    onEffort={(effort) => actions.onSetEffort(w.id, a.id, effort)}
                  />
                  {showTasks && (
                    <div className="ap-bg-section">
                      <div className="ap-bg-head">
                        <span>{bgCount > 0 ? `Background · ${count}` : "Scheduled"}</span>
                      </div>
                      <AgentTasks session={w} agent={a} actions={actions} />
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
        {!archived && (
          <footer className="ap-popover-foot">
            <button
              type="button"
              className="panel-btn ap-add"
              onClick={() => actions.onAddAgent(w.id)}
            >
              {expressive ? (
                <>
                  <ThemeIcon name="add" />
                  Add agent
                </>
              ) : (
                "+ Agent"
              )}
            </button>
            {onRefreshModels && connected && (
              <button
                type="button"
                className="panel-btn ap-refresh-models"
                aria-label="Refresh models"
                title={refreshingModels ? "Refreshing models…" : "Refresh models"}
                disabled={refreshingModels}
                onClick={onRefreshModels}
              >
                {refreshingModels ? "Refreshing…" : "Refresh models"}
              </button>
            )}
            <span className="ap-actions">
              {expressive && activeFocus && onMessageAgent && (
                <button
                  type="button"
                  className="panel-btn ap-compose"
                  onClick={() => {
                    onMessageAgent(shownAgents[0]);
                    onClose();
                  }}
                >
                  <ThemeIcon name="edit" /> Message {shownAgents[0].name}
                </button>
              )}
              {tasks > 0 && (
                <button
                  type="button"
                  className="panel-btn danger"
                  title="Stop the turn, every background task and the wake-ups of this session"
                  onClick={() => actions.onStopAll(w.id)}
                >
                  Stop everything
                </button>
              )}
              {state === "working" && (
                <button
                  type="button"
                  className="panel-btn danger"
                  title={expressive ? "Interrupt running turns in this session" : undefined}
                  onClick={() => actions.onStop(w.id)}
                >
                  {expressive ? "Stop turns" : "Stop"}
                </button>
              )}
            </span>
          </footer>
        )}
      </Surface>
    </div>
  );
}

function contextPct(ctx?: ContextUsage | null): number | null {
  if (!ctx || ctx.window <= 0) return null;
  return Math.min(100, Math.round((ctx.tokens / ctx.window) * 100));
}

function ContextChip({ ctx }: { ctx?: ContextUsage | null }) {
  const pct = contextPct(ctx);
  if (!ctx || pct == null) return null;
  const tone = pct >= 90 ? " ctx-high" : pct >= 70 ? " ctx-warn" : "";
  return (
    <span
      className={`ap-status-chip ctx-chip${tone}`}
      title={`Context: ${ctx.tokens.toLocaleString()} / ${ctx.window.toLocaleString()} tokens`}
    >
      <span className="ctx-bar">
        <span className="ctx-bar-fill" style={{ width: `${pct}%` }} />
      </span>
      ctx {formatTokens(ctx.tokens)} / {formatTokens(ctx.window)} · {pct}%
    </span>
  );
}

function AgentRow({
  expressive,
  agent: a,
  workspace,
  connected,
  archived,
  models,
  onClear,
  onRemove,
  onModel,
  onEffort,
}: {
  expressive?: boolean;
  agent: AgentInfo;
  workspace: Workspace;
  connected: boolean;
  archived: boolean;
  models: ModelOption[];
  onClear: () => void;
  onRemove: () => void;
  onModel: (model: string) => void;
  onEffort: (effort: string) => void;
}) {
  const state = agentState(a);
  const backend = backendOfModel(a.model, models);
  const modelChoices = switchable(a, models);
  const canSwitchModel = !archived && connected && modelChoices.length >= 2;
  const canSwitchEffort = !archived && connected && !!a.effortLevels?.length;
  const staticEffort = !canSwitchEffort ? a.effort : null;
  const hasState = archived || state !== "idle" || !connected;
  const effort = canSwitchEffort ? (
    <label className="ap-status-chip ap-effort-chip" title={`${a.name}'s reasoning effort`}>
      {!expressive && <span className="ap-chip-k">effort</span>}
      <EffortSelect
        className="ap-effort-select ap-effort"
        levels={a.effortLevels!}
        fallback={effortOf(models, a.model).fallback}
        value={a.effort ?? ""}
        onChange={(level) => level && onEffort(level)}
        label={`${a.name}'s reasoning effort`}
      />
    </label>
  ) : (
    staticEffort && (
      <span className="ap-status-chip" title={expressive ? "Reasoning effort" : undefined}>
        {!expressive && "effort "}
        {staticEffort}
      </span>
    )
  );
  const hasStatus = Boolean(
    (!expressive && effort) ||
    a.fast ||
    a.account ||
    (!expressive && contextPct(a.context) != null),
  );
  const model = (
    <>
      {canSwitchModel ? (
        <select
          className={`ap-model mb-${backend}`}
          aria-label={`${a.name}'s model`}
          title="Switch model; the conversation carries over"
          value={a.model}
          onChange={(e) => onModel(e.target.value)}
        >
          {modelChoices.map((id) => (
            <option key={id} value={id}>
              {shortModel(id)}
            </option>
          ))}
        </select>
      ) : (
        <span className={`ap-model-static mb-${backend}`} title={a.model}>
          {shortModel(a.model)}
        </span>
      )}
    </>
  );
  const hasExtra = expressive || hasState || !!a.goal || hasStatus;
  return (
    <div className={`ap-agent as-${state}${hasExtra ? "" : " single"}`}>
      <AgentAvatar expressive={expressive} agent={a} size={32} workspace={workspace} />
      <div className="ap-agent-main">
        <div className="ap-agent-top">
          <span className="ap-agent-name" style={{ color: a.color }}>
            {a.name}
          </span>
          {!expressive && <span className="ap-meta">{model}</span>}
          {!archived && (
            <div className="ap-agent-actions">
              <button
                type="button"
                title="Clear context"
                aria-label={`Clear ${a.name}'s context`}
                onClick={onClear}
              >
                {expressive ? <ThemeIcon name="refresh" /> : <Icon name="clear" />}
              </button>
              <button
                type="button"
                title="Remove"
                aria-label={`Remove ${a.name}`}
                onClick={onRemove}
              >
                {expressive ? <ThemeIcon name="close" /> : <Icon name="close" />}
              </button>
            </div>
          )}
        </div>
        {expressive && (
          <ModelMeter context={a.context}>
            <span className="ap-model-config">
              {model}
              {effort}
            </span>
          </ModelMeter>
        )}
        {hasState && (
          <div className="ap-agent-state">{archived ? "archived" : stateLabel(a, connected)}</div>
        )}
        {a.goal && <div className="ap-goal">🎯 {a.goal}</div>}
        {hasStatus && (
          <div className="ap-agent-status">
            {!expressive && effort}
            {a.fast && (
              <span className="ap-status-chip fast-chip" title="Fast mode">
                ⚡ fast
              </span>
            )}
            {a.account && <span className="ap-status-chip">@{a.account}</span>}
            {!expressive && <ContextChip ctx={a.context} />}
          </div>
        )}
      </div>
    </div>
  );
}

// Models an agent can move to mid-session: those of its backend (a Claude
// transcript, a Codex thread, a Cursor agent, an agy conversation goes on
// only on its own kind). The current one leads even when the list has
// dropped it.
function switchable(a: AgentInfo, models: ModelOption[]): string[] {
  const backend = backendOfModel(a.model, models);
  const ids = models.filter((m) => m.backend === backend).map((m) => m.id);
  return ids.includes(a.model) ? ids : [a.model, ...ids];
}
