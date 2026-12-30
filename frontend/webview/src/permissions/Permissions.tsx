import { t as uiText, useLocale, type MessageKey } from "../i18n";
import { useEffect, useRef, useState } from "react";
import {
  permissionActions,
  type PermissionAction,
  type PermissionEntry,
  type PermissionMode,
  permissionScopeKey,
  type PermissionScope,
  type PermissionsState,
} from "yoke-wire/protocol/permissions";
import { deviceLabel } from "../core/device-label";
import type { useServer, Workspace } from "../state/useServer";
import { OperationDialog } from "../ui/OperationDialog";
import { Icon } from "../ui/icons";
import {
  inheritedRestrictions,
  presets,
  sameModes,
  scopeKind,
  setMode,
  type Modes,
} from "./policy";
import "./permissions.css";

type Server = Pick<
  ReturnType<typeof useServer>,
  | "connected"
  | "hosts"
  | "permissions"
  | "permissionsEnabled"
  | "permissionsError"
  | "projects"
  | "sendPermission"
  | "workspaces"
>;
type Context = { server: Server; workspace?: Workspace; agentId?: string };
const scopeMessages = {
  Global: "global",
  Device: "device",
  Project: "project",
  Session: "session",
  Agent: "agent",
} as const satisfies Record<ReturnType<typeof scopeKind>, MessageKey>;
const presetMessages = {
  Default: "default2",
  "Ask first": "askFirst",
  "Read only": "readOnlyPreset",
  "Block all": "blockAll",
} as const satisfies Record<keyof typeof presets, MessageKey>;
const actions: Record<PermissionAction, string> = {
  get view() {
    return uiText("viewScreensAndBrowsers");
  },
  get input() {
    return uiText("controlScreensAndBrowsers");
  },
  get files() {
    return uiText("searchFilesAndListFolders");
  },
  get transfer() {
    return uiText("sendAndReceiveFiles");
  },
  get dispatch() {
    return uiText("startStopAndArchiveAgents");
  },
  get message() {
    return uiText("messageOtherAgents");
  },
  get history() {
    return uiText("readConversationHistory");
  },
  get project() {
    return uiText("editProjectBoards");
  },
};
function hostName(server: Server, id: string) {
  const host = server.hosts.find((entry) => entry.id === id);
  return host ? deviceLabel(host, server.hosts) : id;
}

function distinctName(list: { id: string; name: string }[], id: string, name: string) {
  return list.some((item) => item.name === name && item.id !== id) ? `${name} (${id})` : name || id;
}

function scopeLabel(server: Server, scope: PermissionScope) {
  const ws = server.workspaces.find((w) => w.id === scope.workspaceId);
  const agent = ws?.agents.find((a) => a.id === scope.agentId);
  const project = server.projects.find((p) => p.id === scope.projectId);
  return [
    uiText(scopeMessages[scopeKind(scope)]),
    agent && ws ? distinctName(ws.agents, agent.id, agent.name) : scope.agentId,
    ws ? distinctName(server.workspaces, ws.id, ws.name) : scope.workspaceId,
    project ? distinctName(server.projects, project.id, project.name) : scope.projectId,
    scope.hostId && hostName(server, scope.hostId),
  ]
    .filter(Boolean)
    .join(" · ");
}
export function PermissionsButton({
  server,
  open,
  onClick,
}: {
  server: Server;
  open: boolean;
  onClick: () => void;
}) {
  useLocale();
  const count = server.permissions?.pending.length ?? 0;
  const label = count ? uiText("permissionsPending", { count }) : uiText("permissions");
  return (
    <button
      type="button"
      className="permissions-button icon-button"
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onClick}
    >
      <Icon name="shield" />
      {count > 0 && (
        <span className="permission-count" aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  );
}

function AccessList({
  server,
  state,
  inspect,
}: {
  server: Server;
  state: PermissionsState;
  inspect: (scope: PermissionScope) => void;
}) {
  useLocale();
  const [now, setNow] = useState(Date.now);
  const running = !!(state.pending.length || state.active.length);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);
  function row(entry: PermissionEntry, pending: boolean) {
    const session = server.workspaces.find((w) => w.id === entry.workspaceId);
    const remaining = Math.max(0, Math.ceil((entry.expiresAt - now) / 1000));
    const decide = (decision: "once" | "15m" | "deny") =>
      server.sendPermission({ type: "permissions_decide", id: entry.id, decision });
    return (
      <article className="permission-entry" key={entry.id}>
        <div className="permission-line">
          <strong>{actions[entry.action]}</strong>
          <time title={new Date(entry.expiresAt).toLocaleTimeString()}>
            {remaining > 60 ? Math.ceil(remaining / 60) + uiText("min") : remaining + uiText("s")}
            {" " + uiText("left")}
          </time>
        </div>
        <div className="permission-identity">
          <bdi>{distinctName(session?.agents ?? [], entry.agentId, entry.agentName)}</bdi> ·{" "}
          <bdi>
            {session
              ? distinctName(server.workspaces, session.id, session.name)
              : entry.workspaceId}
          </bdi>
          {session && (
            <>
              {" "}
              · <bdi>{hostName(server, session.hostId)}</bdi>
            </>
          )}
          {" → "}
          <bdi>{hostName(server, entry.hostId)}</bdi>
        </div>
        <div className="permission-target" dir="auto">
          {entry.target}
        </div>
        <div className="permission-actions">
          <button
            type="button"
            className="text-button"
            onClick={() =>
              inspect({
                workspaceId: entry.workspaceId,
                agentId: entry.agentId,
                hostId: entry.hostId,
              })
            }
          >
            {uiText("agentPolicy")}
          </button>
          {pending ? (
            <>
              <button type="button" className="btn-flat" onClick={() => decide("deny")}>
                {uiText("deny")}
              </button>
              <button type="button" className="btn-flat" onClick={() => decide("15m")}>
                {uiText("allow15Min")}
              </button>
              <button type="button" className="btn-solid" onClick={() => decide("once")}>
                {uiText("allowOnce")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-flat"
              onClick={() =>
                server.sendPermission({
                  type: "permissions_revoke",
                  id: entry.id,
                })
              }
            >
              {uiText("revoke")}
            </button>
          )}
        </div>
      </article>
    );
  }
  return (
    <>
      <div className="permission-line">
        <h3>{uiText("pendingRequests")}</h3>
        {running && (
          <button
            type="button"
            className="btn-flat"
            title={uiText("cancelAllPendingRequestsAndActiveGrants")}
            onClick={() => server.sendPermission({ type: "permissions_revoke", id: "all" })}
          >
            {uiText("revokeAll")}
          </button>
        )}
      </div>
      {state.pending.length ? (
        state.pending.map((entry) => row(entry, true))
      ) : (
        <p>{uiText("noRequestsWaiting")}</p>
      )}
      <h3>{uiText("activeGrants")}</h3>
      {state.active.length ? (
        state.active.map((entry) => row(entry, false))
      ) : (
        <p>{uiText("noActiveGrants")}</p>
      )}
      {running && <p>{uiText("revokeAllCancelsPendingRequestsAndActive")}</p>}
    </>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
  placeholder,
}: {
  label: string;
  value?: string;
  options: { id: string; name: string }[];
  onChange: (id: string) => void;
  placeholder?: string;
}) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of options) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return (
    <label className="dialog-field">
      {label}
      <select value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {value && !options.some((option) => option.id === value) && (
          <option value={value}>{value}</option>
        )}
        {options.map(({ id, name }) => (
          <option key={id} value={id}>
            {duplicates.has(name) ? `${name} (${id})` : name || id}
          </option>
        ))}
      </select>
    </label>
  );
}

function PolicyEditor({
  server,
  workspace,
  agentId,
  state,
  scope,
  select,
}: Context & {
  state: PermissionsState;
  scope: PermissionScope;
  select: (scope: PermissionScope) => void;
}) {
  useLocale();
  const [draft, setDraft] = useState<{ modes: Modes; revision: number }>();
  const key = permissionScopeKey(scope);
  const saved = state.rules.find((r) => permissionScopeKey(r) === key)?.modes ?? {};
  const modes = draft?.modes ?? saved;
  const dirty = !sameModes(modes, saved);
  if (draft && !dirty) setDraft(undefined);
  const stale = dirty && draft?.revision !== state.revision;
  const change = (next: Modes) =>
    setDraft(sameModes(next, saved) ? undefined : { modes: next, revision: state.revision });
  const kind = scopeKind(scope);
  const sessions = server.workspaces.filter((w) => !w.portable && !w.archivedAt && w.agents.length);
  const projects = server.projects.filter((p) => !p.archivedAt);
  const current = sessions.find((w) => w.id === workspace?.id) ?? sessions[0];
  const currentProject =
    projects.find((p) => p.id === current?.projectLink?.projectId) ?? projects[0];
  const selectedWs = sessions.find((w) => w.id === scope.workspaceId);
  const broader = inheritedRestrictions(
    state.rules,
    scope,
    modes,
    selectedWs?.projectLink?.projectId,
  );
  function inherited(action: PermissionAction) {
    const rule = broader[action];
    if (!rule) return;
    const label =
      rule.modes[action] === "deny" ? uiText("blockedBy") : uiText("approvalRequiredBy");
    return <small>{label + scopeLabel(server, rule)}</small>;
  }
  const host = server.hosts.find((h) => h.id === current?.hostId) ?? server.hosts[0];
  const initialAgent = current?.agents.find((a) => a.id === agentId) ?? current?.agents[0];
  const choices: Record<ReturnType<typeof scopeKind>, PermissionScope | undefined> = {
    Global: {},
    Device: host && { hostId: host.id },
    Project: currentProject && { projectId: currentProject.id },
    Session: current && { workspaceId: current.id },
    Agent: current && initialAgent && { workspaceId: current.id, agentId: initialAgent.id },
  };
  function switchSession(workspaceId: string) {
    const next = sessions.find((w) => w.id === workspaceId);
    if (next)
      select({ ...scope, workspaceId, agentId: kind === "Agent" ? next.agents[0].id : undefined });
  }
  return (
    <>
      {state.rules.length > 0 && (
        <Choice
          label={uiText("savedPolicies")}
          options={state.rules.map((r) => ({
            id: permissionScopeKey(r),
            name: scopeLabel(server, r),
          }))}
          value={state.rules.some((r) => permissionScopeKey(r) === key) ? key : ""}
          placeholder={uiText("chooseASavedPolicy")}
          onChange={(id) => {
            const saved = state.rules.find((r) => permissionScopeKey(r) === id);
            if (saved) select(saved);
          }}
        />
      )}
      <div className="permission-scopes">
        <label className="dialog-field">
          {uiText("scope")}
          <select
            value={kind}
            onChange={(event) => {
              const selected = choices[event.target.value as keyof typeof choices];
              if (selected) select(selected);
            }}
          >
            {(Object.keys(choices) as (keyof typeof choices)[]).map((name) => (
              <option key={name} value={name} disabled={!choices[name]}>
                {uiText(scopeMessages[name])}
              </option>
            ))}
          </select>
        </label>
        {kind === "Project" && (
          <Choice
            label={uiText("project")}
            options={projects}
            value={scope.projectId}
            onChange={(projectId) => select({ ...scope, projectId })}
          />
        )}
        {scope.workspaceId && (
          <Choice
            label={uiText("session")}
            options={sessions.map((w) => ({
              id: w.id,
              name: w.name + " · " + hostName(server, w.hostId),
            }))}
            value={scope.workspaceId}
            onChange={switchSession}
          />
        )}
        {scope.agentId && (
          <Choice
            label={uiText("agent")}
            options={selectedWs?.agents ?? []}
            value={scope.agentId}
            onChange={(agentId) => select({ ...scope, agentId })}
          />
        )}
        {kind !== "Global" && (
          <Choice
            label={uiText("targetDevice")}
            options={server.hosts.map((h) => ({
              id: h.id,
              name: deviceLabel(h, server.hosts),
            }))}
            value={scope.hostId}
            placeholder={kind === "Device" ? undefined : uiText("allDevices")}
            onChange={(hostId) => select({ ...scope, hostId: hostId || undefined })}
          />
        )}
      </div>
      <div className="permission-presets" role="group" aria-label={uiText("policyPresets")}>
        {(Object.keys(presets) as (keyof typeof presets)[]).map((name) => (
          <button
            key={name}
            type="button"
            className="text-button"
            aria-pressed={sameModes(modes, presets[name])}
            disabled={stale}
            onClick={() => change(presets[name])}
          >
            {uiText(presetMessages[name])}
          </button>
        ))}
      </div>
      <div className="permission-modes">
        {permissionActions.map((action) => (
          <label key={action}>
            {actions[action]}
            <select
              className="ui-select"
              aria-label={actions[action]}
              value={modes[action] ?? "default"}
              disabled={stale}
              onChange={(event) => {
                change(setMode(modes, action, event.target.value as PermissionMode));
              }}
            >
              <option value="default">{uiText("default2")}</option>
              <option value="ask">{uiText("askFirst")}</option>
              <option value="deny">{uiText("block")}</option>
            </select>
            {inherited(action)}
          </label>
        ))}
      </div>
      <p>{uiText("defaultKeepsExistingPermissionsTheStrictestMatching")}</p>
      {dirty && state.pending.length > 0 && <p>{uiText("savingWillCancelAllPendingRequests")}</p>}
      {stale && <p role="alert">{uiText("policiesChangedElsewhereReloadBeforeEditing")}</p>}
      <div className="dialog-actions">
        {dirty && (
          <button type="button" className="btn-flat" onClick={() => setDraft(undefined)}>
            {stale ? uiText("reload") : uiText("discard")}
          </button>
        )}
        <button
          type="button"
          className="btn-solid"
          disabled={!dirty || stale}
          onClick={() =>
            server.sendPermission({
              type: "permissions_set",
              revision: state.revision,
              rule: { ...scope, modes },
            })
          }
        >
          {dirty && !Object.keys(modes).length ? uiText("removePolicy") : uiText("savePolicy")}
        </button>
      </div>
    </>
  );
}

export function PermissionsDialog({ onClose, ...context }: Context & { onClose: () => void }) {
  useLocale();
  const { server } = context;
  const state = server.permissions;
  const focus = useRef<HTMLButtonElement>(null);
  const [scope, setScope] = useState<PermissionScope>();
  const [policies, setPolicies] = useState(false);
  const inspect = ({ hostId, projectId, workspaceId, agentId }: PermissionScope) => {
    setScope({ hostId, projectId, workspaceId, agentId });
    setPolicies(true);
  };
  return (
    <OperationDialog
      title={uiText("permissions")}
      focus={focus}
      onClose={onClose}
      transient
      className="permissions-dialog"
    >
      <div className="permission-navigation">
        <button
          type="button"
          className="text-button"
          ref={focus}
          aria-pressed={!policies}
          onClick={() => setPolicies(false)}
        >
          {uiText("access")}
          {state && state.pending.length > 0
            ? uiText("parameterPending", { arg1: state.pending.length })
            : ""}
        </button>
        <button
          type="button"
          className="text-button"
          aria-pressed={policies}
          onClick={() => inspect(scope ?? {})}
        >
          {uiText("policies")}
        </button>
        {server.connected && server.permissionsEnabled && (
          <button
            type="button"
            className="icon-button"
            aria-label={uiText("refreshPermissions")}
            onClick={() => server.sendPermission({ type: "permissions_list" })}
          >
            <Icon name="refresh" />
          </button>
        )}
      </div>
      {server.permissionsError && <p role="alert">{server.permissionsError}</p>}
      {!server.connected ? (
        <p role="status">{uiText("reconnectToManagePermissions")}</p>
      ) : !server.permissionsEnabled ? (
        <p role="status">{uiText("permissionPoliciesAreUnavailableForThisConnection")}</p>
      ) : !state ? (
        <p role="status">{uiText("loadingPermissions")}</p>
      ) : (
        <>
          <div hidden={!policies}>
            {scope && (
              <PolicyEditor
                key={permissionScopeKey(scope)}
                {...context}
                state={state}
                scope={scope}
                select={inspect}
              />
            )}
          </div>
          {!policies && <AccessList server={server} state={state} inspect={inspect} />}
        </>
      )}
    </OperationDialog>
  );
}
