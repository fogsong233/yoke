import { t as uiText, useLocale } from "../i18n";
import { reconcile } from "../state/reconcile";
import { useEffect, useRef, useState } from "react";
import type { StudioProps } from "../studio/types";
import { OperationDialog } from "../ui/OperationDialog";
import type { HostInfo, Project, Workspace } from "../state/useServer";
import { deviceLabel } from "../core/device-label";
import { CreateWorkspaceDialog } from "../workspace/dialogs";
import { TaskDialog } from "../workspace/TaskDialog";
import { FolderActivity } from "../workspace/FolderActivity";
import { Icon } from "../ui/icons";

export type WorkspaceOperation = {
  kind: "rename-project" | "bind-folder" | "delete-workspace";
  id: string;
};

function StartActions({ controllers: { tree }, server }: StudioProps) {
  useLocale();
  return (
    <div className="yoke-start-actions">
      <button type="button" disabled={!server.connected} onClick={tree.startConversation}>
        <Icon name="chat" />
        <span>{uiText("newChat")}</span>
      </button>
      <button type="button" disabled={!server.connected} onClick={tree.startProject}>
        <Icon name="board" />
        <span>{uiText("newProject")}</span>
      </button>
    </div>
  );
}

export function StartStage({ onDevices, ...props }: StudioProps & { onDevices: () => void }) {
  useLocale();
  const {
    server,
    controllers: { inspector },
  } = props;
  return (
    <section className="yoke-start-stage" aria-label={uiText("startAWorkspace")}>
      <div className="yoke-start-content">
        {!server.initialized ? (
          <p role="status">
            {server.connected ? uiText("loadingWorkspaces") : uiText("connectingToCenter")}
          </p>
        ) : (
          <>
            <h1>{uiText("startAWorkspace")}</h1>
            <StartActions {...props} />
            <div className="yoke-start-actions">
              <button type="button" onClick={onDevices}>
                <Icon name="screen" />
                <span>{uiText("liveScreens")}</span>
              </button>
              <button type="button" onClick={() => inspector.setDevices(true)}>
                <Icon name="hosts" />
                <span>{uiText("browseDeviceFiles")}</span>
              </button>
            </div>
            {!server.connected && <p role="status">{uiText("disconnected")}</p>}
          </>
        )}
      </div>
    </section>
  );
}

function ConfirmAction({
  title,
  description,
  confirmLabel,
  connected,
  onClose,
  onConfirm,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  connected: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  useLocale();
  const focus = useRef<HTMLButtonElement>(null);
  return (
    <OperationDialog transient title={title} onClose={onClose} focus={focus}>
      <p className="dialog-body">{description}</p>
      {!connected && (
        <p className="dialog-body" role="status">
          {uiText("disconnected")}
        </p>
      )}
      <div className="dialog-actions">
        <button ref={focus} type="button" className="btn-secondary" onClick={onClose}>
          {uiText("cancel")}
        </button>
        <button
          type="button"
          className="btn-danger"
          disabled={!connected}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </OperationDialog>
  );
}

function RenameProject({
  project,
  connected,
  onRename,
  onClose,
}: {
  project: Project;
  connected: boolean;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  useLocale();
  const [name, setName] = useState(project.name);
  const focus = useRef<HTMLInputElement>(null);
  const value = name.trim();
  const valid = connected && value.length > 0 && value !== project.name;
  return (
    <OperationDialog transient title={uiText("renameProject")} focus={focus} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) {
            onRename(value);
            onClose();
          }
        }}
      >
        <label className="dialog-field">
          <span>{uiText("projectName")}</span>
          <input ref={focus} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!connected && (
          <p className="dialog-body" role="status">
            {uiText("disconnected")}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            {uiText("rename")}
          </button>
        </div>
      </form>
    </OperationDialog>
  );
}

function ProjectFolders({
  project,
  hosts,
  workspaces,
  connected,
  onListDirs,
  dirSuggestions,
  onBind,
  onEdit,
  onStart,
  onClose,
}: {
  project: Project;
  hosts: HostInfo[];
  workspaces: readonly Workspace[];
  connected: boolean;
  onListDirs: (prefix: string, hostId?: string) => void;
  dirSuggestions: { hostId?: string; prefix: string; dirs: string[] };
  onBind: (path: string) => void;
  onEdit: (hostId: string, path: string, add: boolean) => void;
  onStart: (hostId: string, path: string) => void;
  onClose: () => void;
}) {
  useLocale();
  const primary = { hostId: project.hostId ?? "local", path: project.root };
  const [hostId, selectHost] = useState(primary.hostId);
  const lead = workspaces.find((w) => w.id === project.leadWorkspaceId);
  const devices = hosts.filter((h) =>
    lead?.portable
      ? h.id === lead.hostId
      : !workspaces.some((w) => w.portable && w.hostId === h.id),
  );
  const adding = !project.taskProject;
  const host = hosts.find((h) => h.id === hostId);
  const hostLabel = host ? deviceLabel(host, hosts) : hostId;
  const online = connected && !!host?.connected;
  const [dirPath, setDirPath] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIdx, setSuggestIdx] = useState(0);
  const members = workspaces.filter((w) => w.projectLink?.projectId === project.id && w.task);
  const sameHostWorkers = members.filter(
    (w) => w.hostId === hostId && w.projectLink?.role !== "lead",
  );
  const remoteTasks = members.filter((w) => w.hostId !== hostId);
  const formatRemote = (w: Workspace) => {
    const device = hosts.find((h) => h.id === w.hostId);
    return `${w.name} (${device ? deviceLabel(device, hosts) : w.hostId})`;
  };
  const access = members
    .map((w) => ({
      id: w.id,
      host: w.hostId,
      archived: w.archivedAt != null,
      agents: w.agents
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const [reviewed, review] = useState(access);
  const focus = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(debounceRef.current);
      clearTimeout(blurTimerRef.current);
    };
  }, []);

  const requestDirs = (value: string) => {
    clearTimeout(debounceRef.current);
    if (!online) return;
    debounceRef.current = setTimeout(
      () =>
        hosts.length === 1 && hosts[0].type === "local"
          ? onListDirs(value)
          : onListDirs(value, hostId),
      120,
    );
  };

  const suggestions =
    (!dirSuggestions.hostId || dirSuggestions.hostId === hostId) &&
    dirSuggestions.prefix === dirPath
      ? dirSuggestions.dirs
      : [];

  const handlePathChange = (value: string) => {
    setDirPath(value);
    setSuggestOpen(true);
    setSuggestIdx(0);
    requestDirs(value);
  };

  const pickSuggestion = (dir: string) => {
    setDirPath(dir);
    setSuggestIdx(0);
    requestDirs(dir);
  };

  const handlePathKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (!suggestOpen || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSuggestIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSuggestIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      pickSuggestion(suggestions[suggestIdx]);
    } else if (e.key === "Escape") {
      setSuggestOpen(false);
    }
  };

  const trimmed = dirPath.trim();
  const needsReview = !adding && reconcile(reviewed, access) !== reviewed;
  const valid = online && trimmed.length > 0 && !needsReview;

  return (
    <OperationDialog
      transient
      title={`${adding ? "Project folders" : "Bind folder"} · ${project.name}`}
      focus={focus}
      onClose={() => (suggestOpen && suggestions.length > 0 ? setSuggestOpen(false) : onClose())}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) {
            if (adding) onEdit(hostId, trimmed, true);
            else onBind(trimmed);
            onClose();
          }
        }}
      >
        {adding ? (
          <>
            <p className="dialog-body">{uiText("pickAFolderToStartAConversation")}</p>
            <div className="project-folders">
              {[primary, ...(project.folders ?? [])].map((folder, i) => {
                const device = devices.find((h) => h.id === folder.hostId);
                return (
                  <div key={JSON.stringify([folder.hostId, folder.path])}>
                    <button
                      type="button"
                      className="text-button"
                      disabled={!connected || !device?.connected}
                      title={folder.path}
                      onClick={() => {
                        onClose();
                        onStart(folder.hostId, folder.path);
                      }}
                    >
                      <Icon name="folder" size={14} />
                      <span>
                        <strong>
                          {device ? deviceLabel(device, hosts) : folder.hostId}
                          {i === 0 ? uiText("primary") : ""}
                        </strong>
                        <span>{folder.path}</span>
                      </span>
                    </button>
                    {i > 0 && (
                      <button
                        type="button"
                        className="icon-button"
                        disabled={!connected}
                        aria-label={uiText("removeFolderParameterOnParameter", {
                          arg1: folder.path,
                          arg2: folder.hostId,
                        })}
                        onClick={() => onEdit(folder.hostId, folder.path, false)}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <label className="dialog-field">
              <span>{uiText("device")}</span>
              <select
                value={hostId}
                onChange={(event) => {
                  clearTimeout(debounceRef.current);
                  selectHost(event.target.value);
                  setDirPath("");
                  setSuggestOpen(false);
                }}
              >
                {devices.map((h) => (
                  <option key={h.id} value={h.id}>
                    {deviceLabel(h, hosts)}
                    {h.connected ? "" : uiText("offline2")}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <p className="dialog-body">
            {uiText("theLeaderAndWorkersOn") + " "}
            {hostLabel}
            {" " + uiText("startFreshSessionsWithFolderAccessGit")}
          </p>
        )}
        <label className="dialog-field path-field">
          <span>{uiText("folderPath")}</span>
          <input
            ref={focus}
            value={dirPath}
            onChange={(e) => handlePathChange(e.target.value)}
            onKeyDown={handlePathKeyDown}
            onFocus={() => {
              clearTimeout(blurTimerRef.current);
              setSuggestOpen(true);
              requestDirs(dirPath);
            }}
            onBlur={() => {
              blurTimerRef.current = setTimeout(() => setSuggestOpen(false), 150);
            }}
            placeholder="~/projects/..."
            autoComplete="off"
            spellCheck={false}
          />
          {suggestOpen && suggestions.length > 0 && (
            <div className="dir-suggest">
              {suggestions.map((dir, i) => (
                <div
                  key={dir}
                  className={`dir-suggest-item ${i === suggestIdx ? "active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickSuggestion(dir);
                  }}
                >
                  {dir}
                </div>
              ))}
            </div>
          )}
        </label>
        {!adding && sameHostWorkers.length > 0 && (
          <p className="dialog-body">
            {uiText("workersGainingFolderAccessOn") + " "}
            {hostLabel}: {sameHostWorkers.map((w) => w.name).join(", ")}.
          </p>
        )}
        {!adding && remoteTasks.length > 0 && (
          <p className="dialog-body">
            {remoteTasks.map(formatRemote).join(", ")}
            {" " + uiText("stayInThisProjectWithoutFolderAccess")}
          </p>
        )}
        {needsReview && (
          <p className="dialog-body" role="status">
            {uiText("projectMembersChangedWhileThisDialogWas")}{" "}
            <button type="button" className="btn-secondary" onClick={() => review(access)}>
              {uiText("confirmUpdatedAccess")}
            </button>
          </p>
        )}
        {online && <FolderActivity workspaces={workspaces} hostId={hostId} cwd={trimmed} />}
        {!online && (
          <p className="dialog-body" role="status">
            {connected ? uiText("deviceOffline") : uiText("disconnected")}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {uiText("cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            {adding ? uiText("addFolder") : uiText("bindFolder")}
          </button>
        </div>
      </form>
    </OperationDialog>
  );
}

export function WorkspaceDialogs({
  operation,
  onCloseOperation,
  ...props
}: StudioProps & {
  operation: WorkspaceOperation | null;
  onCloseOperation: () => void;
}) {
  useLocale();
  const {
    controllers: { tree, session },
    drafts: { workspaceIds },
    server,
  } = props;
  const { start, closeStart, workerProject, workerTargets, startHost, showCreate } = tree;
  const { initialized, connected, projects, workspaces, lastError } = server;
  const { activeWsId, onSelectWorkspace } = session;
  const boardProjectId = props.nav.route.board;
  const cancel = useRef<HTMLButtonElement>(null);
  const pendingCreation = useRef<{
    previous: ReadonlySet<string>;
    previousActiveId: string | null;
    matches: (workspace: Workspace, projects: Project[]) => boolean;
    previousError: string | null;
  } | null>(null);
  useEffect(() => {
    const pending = pendingCreation.current;
    if (!pending) return;
    if (
      !connected ||
      (lastError && lastError !== pending.previousError) ||
      activeWsId !== pending.previousActiveId ||
      boardProjectId
    ) {
      pendingCreation.current = null;
      return;
    }
    const created = workspaces.find(
      (w) => !pending.previous.has(w.id) && pending.matches(w, projects),
    );
    if (created) {
      pendingCreation.current = null;
      onSelectWorkspace(created.id);
    }
  }, [activeWsId, boardProjectId, connected, lastError, onSelectWorkspace, projects, workspaces]);

  function openCreated(
    sent: boolean,
    matches: (workspace: Workspace, projects: Project[]) => boolean,
  ) {
    if (sent && !boardProjectId) {
      pendingCreation.current = {
        previous: workspaceIds,
        previousActiveId: activeWsId,
        matches,
        previousError: lastError,
      };
    }
    return sent;
  }

  const targetProject =
    operation?.kind === "rename-project"
      ? tree.projects.find((p) => p.id === operation.id)
      : undefined;
  const bindProject =
    operation?.kind === "bind-folder"
      ? tree.projects.find((p) => p.id === operation.id && p.archivedAt == null)
      : undefined;
  const targetWorkspace =
    operation?.kind === "delete-workspace"
      ? tree.workspaces.find((w) => w.id === operation.id)
      : undefined;
  if (tree.deletingProject) {
    return (
      <ConfirmAction
        key={tree.deletingProject.id}
        title={uiText("deleteProjectParameter", { arg1: tree.deletingProject.name })}
        description={tree.deleteProjectBody ?? ""}
        confirmLabel="Delete project"
        connected={connected}
        onClose={tree.closeDeleteProject}
        onConfirm={tree.confirmDeleteProject}
      />
    );
  }
  if (tree.purgeBody)
    return (
      <ConfirmAction
        title={uiText("deleteArchivedSessions")}
        description={tree.purgeBody}
        confirmLabel="Delete all"
        connected={connected}
        onClose={tree.closePurge}
        onConfirm={tree.confirmPurge}
      />
    );
  if (targetProject)
    return (
      <RenameProject
        key={targetProject.id}
        project={targetProject}
        connected={connected}
        onRename={(name) => tree.renameProject(targetProject.id, name)}
        onClose={onCloseOperation}
      />
    );
  if (bindProject)
    return (
      <ProjectFolders
        key={JSON.stringify([bindProject.id, bindProject.taskProject])}
        project={bindProject}
        hosts={tree.hosts}
        workspaces={tree.workspaces}
        connected={connected}
        onListDirs={tree.listDirs}
        dirSuggestions={tree.dirSuggestions}
        onBind={(path) => tree.bindProjectFolder(bindProject.id, path)}
        onEdit={(hostId, path, add) => server.editProjectFolder(bindProject.id, hostId, path, add)}
        onStart={(hostId, path) => tree.onCreateWorkspaceIn(path, hostId, bindProject.id)}
        onClose={onCloseOperation}
      />
    );
  if (targetWorkspace)
    return (
      <ConfirmAction
        key={targetWorkspace.id}
        title={uiText("deleteParameter", { arg1: targetWorkspace.name })}
        description={uiText("permanentlyDeleteThisWorkspaceItsMessageHistory")}
        confirmLabel="Delete workspace"
        connected={connected}
        onClose={onCloseOperation}
        onConfirm={() => server.deleteWorkspace(targetWorkspace.id)}
      />
    );

  if (start === "choose") {
    return (
      <OperationDialog title={uiText("newWorkspace")} focus={cancel} onClose={closeStart}>
        <div className="dialog-body">
          {initialized ? (
            <StartActions {...props} />
          ) : (
            <span role="status">
              {connected ? uiText("loadingWorkspaces") : uiText("connectingToCenter")}
            </span>
          )}
        </div>
        <div className="dialog-actions">
          <button ref={cancel} type="button" className="btn-secondary" onClick={closeStart}>
            {uiText("cancel")}
          </button>
        </div>
      </OperationDialog>
    );
  }
  if (initialized && start === "conversation") {
    return (
      <TaskDialog
        key={JSON.stringify([workerProject, startHost])}
        worker={!!workerProject}
        hosts={workerProject ? workerTargets.devices : tree.hosts}
        preferredHostId={startHost ?? workerTargets.preferred}
        connected={connected}
        models={server.models}
        onRefreshModels={server.refreshModels}
        refreshingModels={server.refreshingModels}
        onCreate={
          tree.canCreateConversation
            ? (name, host, model, effort) =>
                openCreated(
                  tree.createConversation(name, host, model, effort),
                  (w) =>
                    !!w.task &&
                    w.name === name &&
                    w.hostId === host &&
                    w.projectLink?.projectId === workerProject,
                )
            : undefined
        }
        onClose={closeStart}
      />
    );
  }
  const projectOnly = initialized && start === "project";
  if (projectOnly || showCreate) {
    const targetProject =
      !projectOnly && tree.createProjectId
        ? tree.projects.find(
            (p) => p.id === tree.createProjectId && !p.taskProject && p.archivedAt == null,
          )
        : undefined;
    const targetLead = targetProject
      ? tree.workspaces.find((w) => w.id === targetProject.leadWorkspaceId)
      : undefined;
    const baseHosts = targetProject
      ? targetLead?.portable
        ? tree.hosts.filter((h) => h.id === targetLead.hostId)
        : tree.hosts.filter((h) => !tree.workspaces.some((w) => w.portable && w.hostId === h.id))
      : tree.hosts;
    const hosts = connected ? baseHosts : baseHosts.map((host) => ({ ...host, connected: false }));
    return (
      <section
        role="dialog"
        aria-modal="true"
        aria-label={projectOnly ? uiText("newProject") : uiText("newWorkspace")}
      >
        <CreateWorkspaceDialog
          key={projectOnly ? "project" : `workspace:${targetProject?.id ?? ""}`}
          workspaces={tree.workspaces}
          hosts={hosts}
          projectOnly={projectOnly}
          targetProjectId={targetProject?.id}
          targetProjectName={targetProject?.name}
          folders={
            targetProject?.folders?.length
              ? [
                  { hostId: targetProject.hostId ?? "local", path: targetProject.root },
                  ...targetProject.folders,
                ]
              : undefined
          }
          onClose={projectOnly ? closeStart : () => tree.setShowCreate(false)}
          onCreate={(name, path, hostId, projectName) =>
            openCreated(
              projectOnly
                ? tree.createProject(name, path, hostId)
                : tree.createWorkspace(name, path, hostId, projectName, targetProject?.id),
              (w, projects) =>
                !w.task &&
                (!hostId || w.hostId === hostId) &&
                (projectOnly
                  ? projects.some((p) => p.leadWorkspaceId === w.id && p.name === name)
                  : w.projectLink?.role !== "lead" &&
                    w.name === name &&
                    (!targetProject || w.projectLink?.projectId === targetProject.id)),
            )
          }
          onListDirs={tree.listDirs}
          dirSuggestions={tree.dirSuggestions}
          initialPath={projectOnly ? undefined : tree.createInPath}
          initialHost={projectOnly ? undefined : tree.createHost}
          projectFolders={projectOnly ? undefined : tree.projectFolders}
        />
      </section>
    );
  }
  return null;
}
