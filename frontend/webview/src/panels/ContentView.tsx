import { useTreeRevision } from "./fileResources";
import { useRef, useState } from "react";
import { copyText } from "../chat/clipboard";
import type { FileRef } from "../chat/fileRef";
import { formatDuration } from "../format";
import type { CodeQuote } from "../panels/FilesPanel";
import { PluginWorkspace } from "../plugin/PluginView";
import { DeviceSurfaces } from "../surface/DeviceSurfaces";
import { BoardStage } from "../project/BoardStage";
import { ChangedPreview, DevicePane, FileExplorer, TasksPane } from "./PreviewPanes";
import type { WorkspaceOperation } from "../workspace/WorkspaceDialogs";
import { useScrollEdges } from "../ui/scrollEdges";
import { TaskSearchPanel } from "../workspace/TaskSearchPanel";
import type { Tab, Trace } from "../layout";
import type { StudioProps } from "../studio/types";

export function tabTitle(tab: Tab, { server }: StudioProps) {
  switch (tab.kind) {
    case "chat":
      return server.workspaces.find((w) => w.id === tab.owner)?.name ?? "Conversation";
    case "file":
      return tab.ref.path.split(/[/\\]/).filter(Boolean).at(-1) ?? tab.ref.path;
    case "diff":
      return tab.file.path.split("/").filter(Boolean).at(-1) ?? tab.file.path;
    case "plugin":
      return tab.title;
    case "screen":
      return `${tab.title} · Live Screen`;
    case "board":
      return `${server.projects.find((project) => project.id === tab.projectId)?.name ?? ""} Board`.trim();
    case "trace":
      return `Trace · ${tab.trace.title}`;
    case "tasks":
      return "Tasks";
    case "devices":
      return "Device files";
    case "search":
      return "Search results";
  }
}

export function ContentView({
  tab,
  manual,
  revealChat,
  onOpenFile,
  onClose,
  onOperation,
  ...props
}: StudioProps & {
  manual: number;
  tab: Exclude<Tab, { kind: "chat" }>;
  revealChat: () => void;
  onOpenFile: (ref: FileRef, owner?: string) => void;
  onClose: () => void;
  onOperation: (value: WorkspaceOperation) => void;
}) {
  const {
    server,
    controllers: { inspector, session, composer, tree, notify },
  } = props;
  const ws = session.activeWs;
  const fileOwner =
    tab.kind === "file" || tab.kind === "diff"
      ? server.workspaces.find((entry) => entry.id === tab.owner && !entry.task)
      : undefined;
  const revision = useTreeRevision(
    fileOwner,
    server.connectionGeneration,
    manual,
    server.workspaces,
  );
  const ask = (quote: CodeQuote) => {
    revealChat();
    composer.askAbout(quote);
  };
  switch (tab.kind) {
    case "file": {
      if (!fileOwner) return <p className="file-note">File workspace unavailable.</p>;
      return (
        <FileExplorer
          revision={revision}
          previewOnly
          owner={fileOwner.id}
          hostId={fileOwner.hostId}
          cwd={fileOwner.cwd}
          roots={inspector.roots}
          target={tab.ref}
          onOpen={(ref, owner) => onOpenFile(ref, owner ?? fileOwner.id)}
          onAsk={ws && ws.archivedAt == null ? ask : undefined}
          onNotify={notify}
        />
      );
    }
    case "diff":
      return fileOwner ? (
        <ChangedPreview
          revision={revision}
          owner={tab.owner}
          dir={tab.dir}
          changes={tab.changes}
          changed={tab.file}
          onOpen={(owner, path) => onOpenFile({ path }, owner)}
          onAsk={ask}
        />
      ) : (
        <p className="file-note">Changes workspace unavailable.</p>
      );
    case "plugin":
      return ws?.id === tab.owner && ws.view?.viewId === tab.viewId ? (
        <PluginWorkspace
          workspaceId={ws.id}
          state={server.pluginStates?.[ws.id]}
          messages={ws.messages}
          onChat={revealChat}
        />
      ) : server.workspaces.some((w) => w.id === tab.owner && w.view?.viewId === tab.viewId) ? (
        <button
          className="text-button"
          type="button"
          onClick={() => session.openWorkspace(tab.owner)}
        >
          Open {tab.title} in its own conversation
        </button>
      ) : (
        <p className="file-note">View unavailable.</p>
      );
    case "screen":
      return (
        <DeviceSurfaces
          hostId={tab.hostId}
          surfaceId={tab.surfaceId}
          workspaceId={ws?.hostId === tab.hostId && ws.archivedAt == null ? ws.id : undefined}
          empty={<p className="file-note">Live screen unavailable.</p>}
        />
      );
    case "board":
      return (
        <BoardStage
          {...props}
          projectId={tab.projectId}
          onRevealChat={revealChat}
          onCloseBoard={onClose}
          onRenameProject={(project) => onOperation({ kind: "rename-project", id: project.id })}
          onBindFolder={(project) => onOperation({ kind: "bind-folder", id: project.id })}
        />
      );
    case "tasks":
      return <TasksPane sessions={inspector.tasks.sessions} actions={inspector.tasks.actions} />;
    case "devices":
      return (
        <DevicePane
          hosts={server.hosts}
          connected={server.connected}
          workspace={ws}
          chats={tree.deviceChats}
          worker={
            session.activeProject && ws?.archivedAt == null
              ? { name: session.activeProject.name, devices: tree.workerTargets.devices }
              : undefined
          }
          onConversation={session.openWorkspace}
          onStart={inspector.openDeviceConversation}
          onSearch={
            inspector.searchable && !inspector.taskSearch ? inspector.searchFromDevices : undefined
          }
          onAsk={ws && ws.archivedAt == null ? ask : undefined}
          onNotify={notify}
        />
      );
    case "search": {
      const search = inspector.taskSearch;
      return ws && search?.requestId === tab.requestId ? (
        <div className="yoke-search-results">
          <TaskSearchPanel
            key={search.requestId}
            search={search}
            hosts={server.hosts}
            connected={server.connected}
            agent={ws.agents.find((agent) => agent.id === search.agentId)?.name}
            onExtract={inspector.extractImages}
            onQuote={ws.archivedAt == null ? ask : undefined}
            onClose={onClose}
            onRetry={inspector.retrySearch}
          />
        </div>
      ) : (
        <p className="file-note">Search ended.</p>
      );
    }
    case "trace":
      return <TraceView trace={tab.trace} notify={notify} />;
  }
}

export function TraceView({ trace, notify }: { trace: Trace; notify: (message: string) => void }) {
  const [wrap, setWrap] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useScrollEdges(scroll, wrap);
  const lines = trace.output ? trace.output.trimEnd().split(/\r?\n/) : [];
  return (
    <>
      <header className="trace-toolbar">
        <strong className="clip">{trace.title}</strong>
        {(trace.exitCode !== undefined || trace.error) && (
          <span className="trace-exit" data-error={trace.error}>
            {trace.exitCode === undefined ? "Failed" : `exit ${trace.exitCode}`}
          </span>
        )}
        {trace.durationMs !== undefined && (
          <span className="trace-duration">{formatDuration(trace.durationMs)}</span>
        )}
        <button
          className="text-button"
          type="button"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          Wrap
        </button>
        <button
          className="text-button"
          type="button"
          onClick={() =>
            void copyText(
              [trace.command, trace.input, trace.output].filter(Boolean).join("\n"),
            ).then((ok) => notify(ok ? "Trace copied" : "Could not copy trace"))
          }
        >
          Copy
        </button>
      </header>
      <div className="code-overflow">
        <div
          className="trace-scroll"
          tabIndex={0}
          aria-label="Trace output"
          role="region"
          ref={scroll}
          data-wrap={wrap}
        >
          {trace.command && (
            <pre className="trace-command">
              <span aria-hidden="true">$ </span>
              {trace.command}
            </pre>
          )}
          {trace.input && <pre className="trace-command">{trace.input}</pre>}
          {!!lines.length && (
            <div className="trace-lines">
              {lines.map((line, index) => (
                <div className="trace-line" key={index}>
                  <span aria-hidden="true">{index + 1}</span>
                  <code>{line || "\u00a0"}</code>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
