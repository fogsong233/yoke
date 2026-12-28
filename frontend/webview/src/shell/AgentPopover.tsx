import { useEffect, useRef, useState } from "react";
import type { ShellProps } from "./types";
import type { Navigation } from "../core/navigation";
import { useTransient } from "../core/navigation";
import { formatTokens, shortModel } from "../format";
import { workCount } from "../panels/SessionTasks";
import type { AgentInfo, AgentPreset, ModelOption } from "../state/useServer";
import { agentState, stateLabel } from "../workspace/agents";
import { AgentGlyph } from "../workspace/avatar";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { EffortSelect, effortOf } from "../workspace/EffortSelect";
import { backendOfModel, defaultModelId, ModelPicker } from "../workspace/ModelPicker";
import { UpgradeTaskDialog } from "../workspace/TaskUpgrade";
import { ShellIcon } from "./icons";

export interface AgentPopoverActions {
  onStop: (id: string) => void;
  onAddAgent: (id: string) => void;
  onClearContext: (id: string, agentId: string) => void;
  onRemoveAgent: (id: string, agentId: string) => void;
  onSetModel: (id: string, agentId: string, model: string) => void;
  onSetEffort: (id: string, agentId: string, effort: string) => void;
  onStopTask: (id: string, agentId: string, taskId: string) => void;
  onCancelWake: (id: string, agentId: string) => void;
  onStopAll: (id: string) => void;
}

export function toggleAgentPopover(nav: Navigation, agentId?: string) {
  const current = nav.route.agents;
  if (current !== undefined && (!agentId || current === agentId)) {
    nav.patch({ agents: undefined }, "close");
  } else {
    nav.patch(
      { board: undefined, agents: agentId ?? "" },
      current === undefined ? "push" : "replace",
    );
  }
}

export function AgentPopover(props: ShellProps) {
  const { controllers, server, nav } = props;
  const { session, tree } = controllers;
  const ws = session.activeWs;
  useTransient(tree.closeUpgrade, tree.upgradeOpen);
  if (!ws) return null;

  const models = session.conversationModels;
  if (tree.upgradeOpen) {
    return (
      <div className="yoke-stream-dialogs">
        <UpgradeTaskDialog
          currentName={ws.name}
          agents={ws.agents}
          workspaces={tree.workspaces}
          hostId={ws.hostId}
          hostConnected={
            server.connected && !session.missingDevice && session.device?.connected !== false
          }
          onListDirs={tree.listDirs}
          dirSuggestions={tree.dirSuggestions}
          onClose={tree.closeUpgrade}
          onUpgrade={tree.confirmUpgrade}
        />
      </div>
    );
  }
  if (session.addAgentFor === ws.id) {
    return (
      <AddAgentForm
        key={ws.id}
        models={models}
        presets={server.presets}
        accounts={session.agentAccounts}
        onRefreshModels={session.refreshDeviceModels}
        refreshingModels={session.refreshingModels}
        close={() => session.setAddAgentFor(null)}
        add={(name, model, preset, account, effort) =>
          session.addAgent(
            ws.id,
            name,
            model,
            preset?.avatar ?? "🤖",
            preset?.color ?? "#888",
            account,
            effort,
          )
        }
      />
    );
  }
  if (!session.agentsOpen || nav.route.board) return null;
  return <AgentMenu key={ws.id} {...props} models={models} />;
}

function AgentMenu({ controllers, server, models }: ShellProps & { models: ModelOption[] }) {
  const { session, composer } = controllers;
  const { closeAgents } = session;
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    menu.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !menu.current?.contains(event.target) &&
        !event.target.closest("[data-yoke-agents-trigger]")
      )
        closeAgents();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      closeAgents();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      if (
        document.activeElement === document.body &&
        previous instanceof HTMLElement &&
        previous.isConnected
      )
        previous.focus({ preventScroll: true });
    };
  }, [closeAgents]);

  const ws = session.activeWs;
  if (!ws) return null;
  const actions = session.agentActions;
  const connected =
    server.connected && !session.missingDevice && session.device?.connected !== false;
  const archived = ws.archivedAt != null;
  const selectedId = session.selectedAgentId ?? session.memberId;
  const focused = ws.agents.find((agent) => agent.id === selectedId);
  const shown = focused ? [focused] : ws.agents;
  const working = ws.agents.some((agent) => agentState(agent) === "working");
  const tasks = workCount([ws]);
  const filter = (agentId: string | null) => {
    session.selectAgent(agentId);
    session.selectMember(agentId);
  };

  return (
    <div
      className="yoke-agent-popover"
      role="dialog"
      aria-label="Session agents"
      ref={menu}
      tabIndex={-1}
    >
      <div className="yoke-agent-popover-head">
        <strong>Session Agents</strong>
        <div>
          {!archived && connected && (
            <button
              type="button"
              className="yoke-head-action"
              aria-label="Refresh models"
              title={session.refreshingModels ? "Refreshing models…" : "Refresh models"}
              disabled={session.refreshingModels}
              onClick={session.refreshDeviceModels}
            >
              {session.refreshingModels ? "Refreshing…" : "Refresh models"}
            </button>
          )}
          {!archived && (
            <button
              type="button"
              className="yoke-agent-add"
              onClick={() => actions.onAddAgent(ws.id)}
            >
              <ShellIcon name="plus" size={13} /> Add agent
            </button>
          )}
          <button
            type="button"
            className="yoke-mini-action"
            aria-label="Close agents"
            onClick={closeAgents}
          >
            <ShellIcon name="close" size={14} />
          </button>
        </div>
      </div>
      {ws.agents.length > 1 && (
        <div className="yoke-agent-filters" role="group" aria-label="Filter agents">
          <button
            type="button"
            className="yoke-head-action"
            aria-pressed={!focused}
            onClick={() => filter(null)}
          >
            All · {ws.agents.length}
          </button>
          {ws.agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="yoke-head-action"
              aria-pressed={agent === focused}
              onClick={() => filter(agent.id)}
            >
              <AgentGlyph agent={agent} size={14} /> {agent.name}
            </button>
          ))}
        </div>
      )}
      <div className="yoke-agent-list">
        {shown.length === 0 && <p>No agents in this session.</p>}
        {shown.map((agent) => (
          <section className="yoke-agent-settings" key={agent.id} aria-label={agent.name}>
            <div className="yoke-agent-settings-head">
              <AgentGlyph agent={agent} size={20} />
              <strong className="yoke-stream-clip">{agent.name}</strong>
              <span className="yoke-agent-state">
                {archived ? "archived" : stateLabel(agent, connected)}
              </span>
              {!archived && (
                <>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title={`Message ${agent.name}`}
                    aria-label={`Message ${agent.name}`}
                    onClick={() => {
                      closeAgents();
                      composer.messageAgent(agent);
                    }}
                  >
                    <ShellIcon name="edit" size={14} />
                  </button>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title="Clear context"
                    aria-label={`Clear ${agent.name}'s context`}
                    onClick={() => actions.onClearContext(ws.id, agent.id)}
                  >
                    <ShellIcon name="archive" size={14} />
                  </button>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title="Remove agent"
                    aria-label={`Remove ${agent.name}`}
                    onClick={() => actions.onRemoveAgent(ws.id, agent.id)}
                  >
                    <ShellIcon name="close" size={14} />
                  </button>
                </>
              )}
            </div>
            <AgentModel
              agent={agent}
              models={models}
              editable={connected && !archived}
              onModel={(model) => actions.onSetModel(ws.id, agent.id, model)}
              onEffort={(effort) => actions.onSetEffort(ws.id, agent.id, effort)}
            />
            {agent.goal && <div className="yoke-agent-goal">{agent.goal}</div>}
          </section>
        ))}
      </div>
      {!archived && (working || tasks > 0) && (
        <footer className="yoke-agent-popover-foot">
          {working && (
            <button
              type="button"
              className="yoke-head-action"
              onClick={() => actions.onStop(ws.id)}
            >
              Stop turns
            </button>
          )}
          {tasks > 0 && (
            <button
              type="button"
              className="yoke-head-action"
              onClick={() => actions.onStopAll(ws.id)}
            >
              Stop everything
            </button>
          )}
        </footer>
      )}
    </div>
  );
}

function AgentModel({
  agent,
  models,
  editable,
  onModel,
  onEffort,
}: {
  agent: AgentInfo;
  models: ModelOption[];
  editable: boolean;
  onModel: (model: string) => void;
  onEffort: (effort: string) => void;
}) {
  const backend = backendOfModel(agent.model, models);
  const choices = models.filter((model) => model.backend === backend);
  const selected = choices.find((model) => model.id === agent.model);
  const label = selected?.label ?? shortModel(agent.model);
  const canSwitch = editable && choices.some((model) => model.id !== agent.model);
  const ctx = agent.context;
  return (
    <div className="yoke-agent-meta">
      {canSwitch ? (
        <select
          aria-label={`${agent.name}'s model`}
          value={agent.model}
          onChange={(event) => onModel(event.currentTarget.value)}
        >
          {!selected && <option value={agent.model}>{label}</option>}
          {choices.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}
            </option>
          ))}
        </select>
      ) : (
        <span title={agent.model}>{label}</span>
      )}
      {editable && !!agent.effortLevels?.length ? (
        <EffortSelect
          levels={agent.effortLevels}
          fallback={effortOf(models, agent.model).fallback}
          value={agent.effort ?? ""}
          label={`${agent.name}'s reasoning effort`}
          onChange={(level) => {
            if (level) onEffort(level);
          }}
        />
      ) : (
        agent.effort && <span title="Reasoning effort">{agent.effort}</span>
      )}
      {agent.fast && <span title="Fast mode">Fast</span>}
      {agent.account && <span>@{agent.account}</span>}
      {ctx && ctx.window > 0 && (
        <span
          title={`Context: ${ctx.tokens.toLocaleString()} / ${ctx.window.toLocaleString()} tokens`}
        >
          {formatTokens(ctx.tokens)} / {formatTokens(ctx.window)}
        </span>
      )}
    </div>
  );
}

export function AddAgentForm({
  models,
  presets,
  accounts,
  onRefreshModels,
  refreshingModels = false,
  close,
  add,
}: {
  models: ModelOption[];
  presets: AgentPreset[];
  accounts: string[];
  onRefreshModels?: () => void;
  refreshingModels?: boolean;
  close: () => void;
  add: (
    name: string,
    model: string,
    preset?: AgentPreset,
    account?: string,
    effort?: string,
  ) => void;
}) {
  const [presetIndex, setPresetIndex] = useState(0);
  const [name, setName] = useState("");
  const [model, setModel] = useState(() => defaultModelId(models));
  const [modelOpen, setModelOpen] = useState(false);
  const [effort, setEffort] = useState("");
  const [account, setAccount] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const preset = presets[presetIndex];
  const modelOptions = effortOf(models, model);
  const canUseAccount = models.find(({ id }) => id === model)?.backend === "claude";
  const closeModel = () => setModelOpen(false);
  useTransient(closeModel, modelOpen);
  useDialogKeys(form, () => (modelOpen ? closeModel() : close()));
  const overlay = useOverlayDismiss(close, modelOpen);

  return (
    <div className="yoke-stream-dialogs">
      <div className="dialog-overlay" {...overlay}>
        <form
          className="dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Add agent"
          tabIndex={-1}
          ref={form}
          onSubmit={(event) => {
            event.preventDefault();
            if (!models.some(({ id }) => id === model)) return;
            add(
              name.trim() || preset?.name || "Agent",
              model,
              preset,
              (canUseAccount && account) || undefined,
              effort || undefined,
            );
            close();
          }}
        >
          <div className="dialog-title">Add agent</div>
          {presets.length > 0 && (
            <div className="yoke-agent-presets" role="group" aria-label="Agent presets">
              {presets.map((item, index) => (
                <button
                  type="button"
                  key={item.name}
                  className="yoke-head-action"
                  aria-pressed={presetIndex === index}
                  onClick={() => {
                    setPresetIndex(index);
                    setName("");
                  }}
                >
                  <AgentGlyph agent={item} size={16} /> {item.name}
                </button>
              ))}
            </div>
          )}
          <label className="dialog-field">
            <span>Name (or use preset)</span>
            <input
              value={name}
              placeholder={preset?.name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <div className="dialog-field">
            <span>Model</span>
            <ModelPicker
              models={models}
              value={model}
              open={modelOpen}
              onOpenChange={setModelOpen}
              onRefresh={onRefreshModels}
              refreshing={refreshingModels}
              onChange={(next) => {
                setModel(next);
                if (!effortOf(models, next).levels.includes(effort)) setEffort("");
              }}
            />
          </div>
          {modelOptions.levels.length > 0 && (
            <label className="dialog-field">
              <span>Effort</span>
              <EffortSelect
                {...modelOptions}
                value={effort}
                onChange={setEffort}
                label="Reasoning effort"
                fresh
              />
            </label>
          )}
          {canUseAccount && accounts.length > 0 && (
            <label className="dialog-field">
              <span>Account</span>
              <select value={account} onChange={(event) => setAccount(event.currentTarget.value)}>
                <option value="">local (default)</option>
                {accounts.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn-secondary" onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={!models.some(({ id }) => id === model)}
            >
              Add
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
