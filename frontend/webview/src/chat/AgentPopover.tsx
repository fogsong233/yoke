import { t as uiText, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { StudioProps } from "../studio/types";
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
import { Icon } from "../ui/icons";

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

export function AgentPopover(props: StudioProps) {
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

function AgentMenu({ controllers, server, models }: StudioProps & { models: ModelOption[] }) {
  useLocale();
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
      aria-label={uiText("sessionAgents")}
      ref={menu}
      tabIndex={-1}
    >
      <div className="yoke-agent-popover-head">
        <strong>{uiText("sessionAgents2")}</strong>
        <div>
          {!archived && connected && (
            <button
              type="button"
              className="yoke-head-action"
              aria-label={uiText("refreshModels")}
              title={
                session.refreshingModels ? uiText("refreshingModels") : uiText("refreshModels")
              }
              disabled={session.refreshingModels}
              onClick={session.refreshDeviceModels}
            >
              {session.refreshingModels ? uiText("refreshing") : uiText("refreshModels")}
            </button>
          )}
          {!archived && (
            <button
              type="button"
              className="yoke-agent-add"
              onClick={() => actions.onAddAgent(ws.id)}
            >
              <Icon name="plus" size={13} />
              {" " + uiText("addAgent")}
            </button>
          )}
          <button
            type="button"
            className="yoke-mini-action"
            aria-label={uiText("closeAgents")}
            onClick={closeAgents}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
      {ws.agents.length > 1 && (
        <div className="yoke-agent-filters" role="group" aria-label={uiText("filterAgents")}>
          <button
            type="button"
            className="yoke-head-action"
            aria-pressed={!focused}
            onClick={() => filter(null)}
          >
            {uiText("all") + " "}
            {ws.agents.length}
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
        {shown.length === 0 && <p>{uiText("noAgentsInThisSession")}</p>}
        {shown.map((agent) => (
          <section className="yoke-agent-settings" key={agent.id} aria-label={agent.name}>
            <div className="yoke-agent-settings-head">
              <AgentGlyph agent={agent} size={20} />
              <strong className="yoke-stream-clip">{agent.name}</strong>
              <span className="yoke-agent-state">
                {archived ? uiText("archived2") : stateLabel(agent, connected)}
              </span>
              {!archived && (
                <>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title={uiText("messageParameter", { arg1: agent.name })}
                    aria-label={uiText("messageParameter", { arg1: agent.name })}
                    onClick={() => {
                      closeAgents();
                      composer.messageAgent(agent);
                    }}
                  >
                    <Icon name="edit" size={14} />
                  </button>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title={uiText("clearContext")}
                    aria-label={uiText("clearParameterSContext", { arg1: agent.name })}
                    onClick={() => actions.onClearContext(ws.id, agent.id)}
                  >
                    <Icon name="archive" size={14} />
                  </button>
                  <button
                    type="button"
                    className="yoke-mini-action"
                    title={uiText("removeAgent")}
                    aria-label={uiText("removeParameter", { arg1: agent.name })}
                    onClick={() => actions.onRemoveAgent(ws.id, agent.id)}
                  >
                    <Icon name="close" size={14} />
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
              {uiText("stopTurns")}
            </button>
          )}
          {tasks > 0 && (
            <button
              type="button"
              className="yoke-head-action"
              onClick={() => actions.onStopAll(ws.id)}
            >
              {uiText("stopEverything")}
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
  useLocale();
  const backend = agent.backend ?? backendOfModel(agent.model, models);
  const harness = models.find((model) => model.id === agent.model)?.harness;
  const choices = models.filter(
    (model) => model.backend === backend && (backend !== "acp" || model.harness === harness),
  );
  const selected = choices.find((model) => model.id === agent.model);
  const label = selected?.label ?? shortModel(agent.model);
  const canSwitch = editable && choices.some((model) => model.id !== agent.model);
  const ctx = agent.context;
  return (
    <div className="yoke-agent-meta">
      {canSwitch ? (
        <select
          aria-label={uiText("parameterSModel", { arg1: agent.name })}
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
          label={uiText("parameterSReasoningEffort", { arg1: agent.name })}
          onChange={(level) => {
            if (level) onEffort(level);
          }}
        />
      ) : (
        agent.effort && <span title={uiText("reasoningEffort")}>{agent.effort}</span>
      )}
      {agent.fast && <span title={uiText("fastMode")}>{uiText("fast")}</span>}
      {agent.account && <span>@{agent.account}</span>}
      {ctx && ctx.window > 0 && (
        <span
          title={uiText("contextParameterParameterTokens", {
            arg1: ctx.tokens.toLocaleString(),
            arg2: ctx.window.toLocaleString(),
          })}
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
  useLocale();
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
          aria-label={uiText("addAgent")}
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
          <div className="dialog-title">{uiText("addAgent")}</div>
          {presets.length > 0 && (
            <div className="yoke-agent-presets" role="group" aria-label={uiText("agentPresets")}>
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
            <span>{uiText("nameOrUsePreset")}</span>
            <input
              value={name}
              placeholder={preset?.name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <div className="dialog-field">
            <span>{uiText("model")}</span>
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
              <span>{uiText("effort")}</span>
              <EffortSelect
                {...modelOptions}
                value={effort}
                onChange={setEffort}
                label={uiText("reasoningEffort")}
                fresh
              />
            </label>
          )}
          {canUseAccount && accounts.length > 0 && (
            <label className="dialog-field">
              <span>{uiText("account")}</span>
              <select value={account} onChange={(event) => setAccount(event.currentTarget.value)}>
                <option value="">{uiText("localDefault")}</option>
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
              {uiText("cancel")}
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={!models.some(({ id }) => id === model)}
            >
              {uiText("add")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
