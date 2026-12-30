import { t as uiText, useLocale } from "../i18n";
import { useState, useContext } from "react";
import { SurfaceContext } from "../surface/surface-context";
import { Icon } from "../ui/icons";
import { fileQuery } from "../core/file-target";
import { deviceLabel } from "../core/device-label";
import type { StudioProps } from "../studio/types";
import type { Content, Tab } from "../layout";
import type { StartDrag } from "../layout/useCanvas";
import { fileRoots } from "./scope";
import { FileTree } from "./FileTree";
import { ChangesPanel } from "./ChangesTree";
import { WorktreeSwitcher } from "./WorktreeSwitcher";
import { useDeviceFolds } from "./TreeProvider";
import { useTreeRevision, type TreeHandle } from "./fileResources";
import type { Workspace } from "../state/useServer";

type ResourcesProps = {
  app: StudioProps;
  changes: boolean;
  mode: "tree" | "list";
  manual: number;
  query?: string;
  showDevices: () => void;
  bind?: () => void;
  open: (content: Content) => void;
  startDrag: StartDrag;
  selection?: Tab;
  handles: Map<string, TreeHandle>;
};

function Root({
  owner,
  app: { server },
  changes,
  mode,
  manual,
  query,
  open,
  startDrag,
  selection,
  handles,
}: ResourcesProps & { owner: Workspace }) {
  const { cwd, id, hostId } = owner;
  const revision = useTreeRevision(owner, server.connectionGeneration, manual, server.workspaces);
  const online =
    server.connected &&
    (server.hosts.find((h) => h.id === hostId)?.connected ?? hostId === "local");
  const ref = (handle: TreeHandle | null) => {
    if (handle) handles.set(id, handle);
    else handles.delete(id);
  };
  const shared = { query: fileQuery(id), online, revision, ref, filter: query };
  const file = (path: string): Content => ({ kind: "file", owner: id, ref: { path } });
  return (
    <div className="resource-root">
      <WorktreeSwitcher
        workspace={owner}
        showBranch={!changes}
        connected={online}
        worktrees={server.worktrees[id]?.worktrees}
        dirSuggestions={server.dirSuggestions}
        onListWorktrees={() => server.listWorktrees(id)}
        onListDirs={(prefix) => server.listDirs(prefix, hostId)}
        onSelectCwd={(path) => server.setWorkspaceCwd(id, path)}
      />
      {changes ? (
        <ChangesPanel
          {...shared}
          dir={cwd || "."}
          mode={mode}
          activePath={
            selection?.kind === "diff" && selection.owner === id ? selection.file.path : undefined
          }
          onOpen={({ top, against }, file) =>
            open({ kind: "diff", owner: id, dir: cwd || ".", changes: { top, against }, file })
          }
        />
      ) : (
        <FileTree
          {...shared}
          root={cwd || "."}
          activePath={
            selection?.kind === "file" && selection.owner === id ? selection.ref.path : undefined
          }
          onOpen={(path) => open(file(path))}
          onDrag={(event, path) => startDrag(event, file(path))}
        />
      )}
    </div>
  );
}

export function Resources(props: ResourcesProps) {
  useLocale();
  const {
    app: {
      server,
      controllers: { session, inspector, tree },
    },
    changes,
    open,
    showDevices,
    bind,
  } = props;
  const { surfaces } = useContext(SurfaceContext);
  const folds = useDeviceFolds(
    session.activeProject?.id,
    session.activeWsId,
    changes ? "changes" : "files",
  );
  const roots = fileRoots(
    [...inspector.tasks.sessions].sort(
      (a, b) =>
        Number(b.projectLink?.role === "lead") - Number(a.projectLink?.role === "lead") ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    ),
  )
    .map((r) => server.workspaces.find((w) => w.id === r.wsId)!)
    .filter(Boolean);
  const project = session.activeProject;
  const extra =
    project?.folders?.filter(
      (f) => !roots.some((w) => w.hostId === f.hostId && w.cwd === f.path),
    ) ?? [];
  const hosts = new Set([
    ...roots.map((w) => w.hostId),
    ...extra.map((f) => f.hostId),
    ...surfaces.map((s) => s.hostId),
  ]);
  return (
    <>
      {[...hosts].map((id) => {
        const host = server.hosts.find((h) => h.id === id);
        const name = host ? deviceLabel(host, server.hosts) : id;
        const screens = surfaces.filter((s) => s.hostId === id);
        const directories = roots.filter((w) => w.hostId === id);
        if (changes && !directories.length) return null;
        const collapsed = folds.collapsed(id);
        return (
          <section className="device-group" key={id} aria-label={name}>
            <button
              type="button"
              className="device-heading"
              aria-expanded={!collapsed}
              onClick={() => folds.toggle(id)}
            >
              <Icon name={collapsed ? "chevron" : "chevronDown"} size={12} />
              <Icon
                name={screens.some((s) => s.kind === "android") ? "screen" : "device"}
                size={14}
              />
              <strong className="clip">{name}</strong>
              {(!server.connected || host?.connected === false) && (
                <small>{uiText("offline4")}</small>
              )}
            </button>
            <div hidden={collapsed}>
              {directories.map((owner) => (
                <Root {...props} key={owner.id} owner={owner} />
              ))}
              {!changes &&
                extra
                  .filter((f) => f.hostId === id)
                  .map((f) => (
                    <button
                      className="resource-link"
                      key={f.path}
                      title={f.path}
                      disabled={!server.connected || !host?.connected}
                      onClick={() => tree.onCreateWorkspaceIn(f.path, id, project?.id)}
                    >
                      <Icon name="folder" />
                      <span className="clip">
                        {f.path.split(/[\\/]/).filter(Boolean).at(-1) ?? f.path}
                      </span>
                      <Icon name="plus" size={12} />
                    </button>
                  ))}
              {!changes &&
                screens.map((s) => (
                  <button
                    className="resource-link"
                    key={s.id}
                    title={s.title}
                    onClick={() =>
                      open({ kind: "screen", hostId: id, surfaceId: s.id, title: s.title })
                    }
                  >
                    <Icon
                      name={
                        s.kind === "android" ? "screen" : s.kind === "browser" ? "view" : "device"
                      }
                    />
                    <span className="clip">{s.title}</span>
                  </button>
                ))}
            </div>
          </section>
        );
      })}
      {!roots.length && (
        <div className="panel-note">
          {project?.taskProject
            ? uiText("noProjectFolderBound")
            : session.activeWs?.task
              ? uiText("thisChatHasNoWorkingDirectory")
              : uiText("noWorkspaceFolderSelected")}
          {bind && (
            <button className="text-button" disabled={!server.connected} onClick={bind}>
              {uiText("bindFolder")}
            </button>
          )}
          <button className="text-button" onClick={showDevices}>
            {uiText("browseDeviceFiles")}
          </button>
        </div>
      )}
    </>
  );
}

export function useTreeHandles() {
  const [handles] = useState(() => new Map<string, TreeHandle>());
  const [manual, refresh] = useState(0);
  return {
    handles,
    manual,
    refresh: () => refresh((n) => n + 1),
    toggle: () => {
      const expanded = [...handles.values()].some((tree) => tree.hasExpanded());
      for (const tree of handles.values()) {
        if (expanded) tree.collapseAll();
        else tree.expandAll();
      }
    },
  };
}
