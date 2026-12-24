import { useEffect, useId, useRef, useState, type RefObject, type ReactNode } from "react";
import type { ShellProps } from "./types";
import { useTransient } from "../core/navigation";
import type { Project, Workspace } from "../state/useServer";
import { CreateWorkspaceDialog, useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { TaskDialog } from "../workspace/TaskDialog";
import { ShellIcon } from "./icons";

export type WorkspaceOperation = { kind: "rename-project" | "delete-workspace"; id: string };

function StartActions({ controllers: { tree }, server }: ShellProps) {
  return (
    <div className="yoke-start-actions">
      <button type="button" disabled={!server.connected} onClick={tree.startConversation}>
        <ShellIcon name="chat" />
        <span>New chat</span>
      </button>
      <button type="button" disabled={!server.connected} onClick={tree.startProject}>
        <ShellIcon name="board" />
        <span>New project</span>
      </button>
    </div>
  );
}

export function StartStage(props: ShellProps) {
  const {
    server,
    controllers: { inspector },
  } = props;
  return (
    <section className="yoke-start-stage" aria-label="Start a workspace">
      <div className="yoke-start-content">
        {!server.initialized ? (
          <p role="status">{server.connected ? "Loading workspaces…" : "Connecting to center…"}</p>
        ) : (
          <>
            <h1>Start a workspace</h1>
            <StartActions {...props} />
            <div className="yoke-start-actions">
              <button type="button" onClick={() => inspector.setDevices(true)}>
                <ShellIcon name="hosts" />
                <span>Browse device files</span>
              </button>
            </div>
            {!server.connected && <p role="status">Disconnected</p>}
          </>
        )}
      </div>
    </section>
  );
}

function Dialog({
  title,
  focus,
  onClose,
  transient = false,
  children,
}: {
  title: string;
  focus: RefObject<HTMLElement | null>;
  onClose: () => void;
  transient?: boolean;
  children: ReactNode;
}) {
  const label = useId();
  const overlay = useOverlayDismiss(onClose);
  useDialogKeys(focus, onClose);
  useTransient(onClose, transient);
  return (
    <div className="dialog-overlay" {...overlay}>
      <section
        className="dialog yoke-operation-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={label}
      >
        <header className="yoke-dialog-heading">
          <h2 id={label}>{title}</h2>
          <button
            type="button"
            className="yoke-mini-button"
            aria-label={`Close ${title}`}
            onClick={onClose}
          >
            <ShellIcon name="close" size={13} />
          </button>
        </header>
        {children}
      </section>
    </div>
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
  const focus = useRef<HTMLButtonElement>(null);
  return (
    <Dialog transient title={title} onClose={onClose} focus={focus}>
      <p className="dialog-body">{description}</p>
      {!connected && (
        <p className="dialog-body" role="status">
          Disconnected
        </p>
      )}
      <div className="dialog-actions">
        <button ref={focus} type="button" className="btn-secondary" onClick={onClose}>
          Cancel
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
    </Dialog>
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
  const [name, setName] = useState(project.name);
  const focus = useRef<HTMLInputElement>(null);
  const value = name.trim();
  const valid = connected && value.length > 0 && value !== project.name;
  return (
    <Dialog transient title="Rename project" focus={focus} onClose={onClose}>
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
          <span>Project name</span>
          <input ref={focus} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!connected && (
          <p className="dialog-body" role="status">
            Disconnected
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!valid}>
            Rename
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function WorkspaceDialogs({
  operation,
  onCloseOperation,
  ...props
}: ShellProps & {
  operation: WorkspaceOperation | null;
  onCloseOperation: () => void;
}) {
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
  const targetWorkspace =
    operation?.kind === "delete-workspace"
      ? tree.workspaces.find((w) => w.id === operation.id)
      : undefined;
  if (tree.deletingProject) {
    return (
      <ConfirmAction
        key={tree.deletingProject.id}
        title={`Delete project ${tree.deletingProject.name}`}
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
        title="Delete archived sessions"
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
  if (targetWorkspace)
    return (
      <ConfirmAction
        key={targetWorkspace.id}
        title={`Delete ${targetWorkspace.name}`}
        description="Permanently delete this workspace, its message history and logs."
        confirmLabel="Delete workspace"
        connected={connected}
        onClose={onCloseOperation}
        onConfirm={() => server.deleteWorkspace(targetWorkspace.id)}
      />
    );

  if (start === "choose") {
    return (
      <Dialog title="New workspace" focus={cancel} onClose={closeStart}>
        <div className="dialog-body">
          {initialized ? (
            <StartActions {...props} />
          ) : (
            <span role="status">{connected ? "Loading workspaces…" : "Connecting to center…"}</span>
          )}
        </div>
        <div className="dialog-actions">
          <button ref={cancel} type="button" className="btn-secondary" onClick={closeStart}>
            Cancel
          </button>
        </div>
      </Dialog>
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
    const hosts = connected
      ? tree.hosts
      : tree.hosts.map((host) => ({ ...host, connected: false }));
    return (
      <section
        role="dialog"
        aria-modal="true"
        aria-label={projectOnly ? "New project" : "New workspace"}
      >
        <CreateWorkspaceDialog
          key={projectOnly ? "project" : "workspace"}
          workspaces={tree.workspaces}
          hosts={hosts}
          projectOnly={projectOnly}
          onClose={projectOnly ? closeStart : () => tree.setShowCreate(false)}
          onCreate={(name, path, hostId, projectName) =>
            openCreated(
              projectOnly
                ? tree.createProject(name, path, hostId)
                : tree.createWorkspace(name, path, hostId, projectName),
              (w, projects) =>
                !w.task &&
                (!hostId || w.hostId === hostId) &&
                (projectOnly
                  ? projects.some((p) => p.leadWorkspaceId === w.id && p.name === name)
                  : w.projectLink?.role !== "lead" && w.name === name),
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
