import {
  pluginFetchReply,
  pluginState,
  webAppResponse,
  widgetActionReply,
  widgetPatch,
  type PluginFetchReply,
  type WebAppResponse,
  type Widget,
  type WorkspaceView,
} from "agent-team-wire/protocol/plugin";
import type { z } from "zod";
import type { SearchGrant, SearchRun } from "agent-team-wire/protocol/task-search";
import type { PdfResult } from "agent-team-wire/protocol/task-pdf";
import { Outbox, isExpired } from "./outbox";
import { Delivery, type MessageDelivery } from "./delivery";
export type { MessageDelivery } from "./delivery";
import { createSurfaceCenter } from "../surface/center";
import { useState, useEffect, useRef, useCallback } from "react";
import type { PermissionRequest, PermissionsState } from "agent-team-wire/protocol/permissions";
import {
  MOCK_WORKSPACES,
  MOCK_PROJECTS,
  MOCK_PROJECT_WORKSPACES,
  MOCK_SYSTEM_STATUS,
  MOCK_PRESETS,
  MOCK_MODELS,
} from "../dev/mockData";
import {
  applyStreamBatch,
  downgradedMessageIds,
  mergeDetailEvents,
  mergeLatestPage,
  PendingEvent,
  withoutLiveThinking,
} from "./stream";

// Liveness probing. Mobile browsers freeze the page when the screen turns off
// or the app goes to the background and the socket often dies underneath it
// without a close event, so the UI would sit on "working" forever. Probe on
// every return to the foreground and on a slow timer while visible; a probe
// with no answer means the socket is dead and gets replaced.
export const PROBE_TIMEOUT_MS = 5_000;
export const HEARTBEAT_MS = 30_000;
const RECONNECT_DELAY_MS = 2_000;
// Hidden tabs get no animation frames; stream events still need applying.
export const HIDDEN_FLUSH_MS = 1_000;

export interface ToolInput {
  tool: string;
  file_path?: string;
  file_paths?: string[];
  command?: string;
  old_string?: string;
  new_string?: string;
}

export interface SubAgentInfo {
  taskId: string;
  description: string;
  prompt?: string;
  agentType?: string;
  // SDK task type; absent on older records (all agents).
  taskType?: string;
  status?: "running" | "completed" | "failed" | "stopped";
  lastTool?: string;
  usage?: { totalTokens: number; toolUses: number; durationMs: number };
  // From the task's start to its end: every kind of task.
  durationMs?: number;
  summary?: string;
  eventCount?: number;
  events?: StreamEvent[];
  // Client-only, on a card whose transcript was never loaded: nested tasks
  // whose progress entry it gained live (the next one replaces it).
  liveProgress?: string[];
  hasPrompt?: boolean;
  summaryLength?: number;
}

export type NoticeLevel = "info" | "notice" | "warning" | "error" | "schedule" | "wakeup" | "skill";

export type RunState = "idle" | "working" | "waiting" | "sleeping";

export interface GitInfo {
  branch: string | null;
  dirty: number;
  ahead: number;
  behind: number;
}

export interface WorktreeEntry {
  path: string;
  branch: string | null;
  dirty: number;
  ahead: number;
  behind: number;
  current: boolean;
}

export interface PrInfo {
  number: number;
  url: string;
  title: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  checks: "success" | "failure" | "pending" | null;
}

export interface ContextUsage {
  tokens: number;
  window: number;
}

// Thinking over a whole turn (Claude only).
export interface ThinkingStats {
  tokens: number;
  durationMs: number;
}

export interface StreamEvent {
  kind: string;
  content: string;
  toolName?: string;
  level?: NoticeLevel;
  toolInput?: ToolInput;
  step?: number;
  contentOffset?: number;
  toolUseId?: string;
  isMarkdown?: boolean;
  // A tool_result the tool reported as failed.
  isError?: boolean;
  toolResult?: string;
  toolResultIsMarkdown?: boolean;
  toolResultIsError?: boolean;
  // A finished thinking block: how long it took and, once its API call
  // ends, how many tokens it spent. A tool call: from call to result.
  durationMs?: number;
  // A tool call's start, when its backend gives it: a running one counts up.
  startedAt?: number;
  tokens?: number;
  subagent?: SubAgentInfo;
  // Present on summary pages instead of the bodies.
  contentLength?: number;
  bodyLength?: number;
  resultLength?: number;
}

export interface MessageImage {
  name: string;
  url: string;
}

export interface ForwardRef {
  messageId: string;
  fromAgent: string;
  fromAvatar: string;
  preview: string;
}

export type ProjectRole = "lead" | "worker";

export interface ProjectLink {
  projectId: string;
  role: ProjectRole;
  isolated?: boolean;
  unreported?: boolean;
}

export interface MessageOrigin {
  workspaceId: string;
  name: string;
  role: "lead" | "worker" | "peer" | "panel";
  projectId?: string;
}

// A project's objectives (server: project/objectives.ts).
export type ObjectiveStatus = "active" | "later" | "done" | "dropped";
export type Priority = "high" | "normal" | "low";
export type TaskState = "todo" | "doing" | "review" | "done" | "dropped";

export interface ObjectiveTask {
  id: string;
  text: string;
  state: TaskState;
  session?: string;
}

export interface ObjectiveDecision {
  id: string;
  question: string;
  outcome?: string;
}

export interface Objective {
  id: string;
  area: string;
  title: string;
  goal: string;
  status: ObjectiveStatus;
  priority: Priority;
  reason?: string;
  // Where it stands, and when and at which commit that was written.
  context?: string;
  contextWritten?: number;
  contextCommit?: string;
  dependsOn: string[];
  tasks: ObjectiveTask[];
  decisions: ObjectiveDecision[];
  sessions: string[];
  // Links to design docs.
  notes?: string;
  updatedAt: number;
  // In the archive, out of the board's main view.
  archived?: boolean;
}

// A file the server could not read.
export interface BrokenObjective {
  id: string;
  error: string;
  archived?: boolean;
}

// A project's issues, one module per file (server: project/issues.ts).
export type IssueState = "open" | "decision" | "accepted";
export type Evidence = "R" | "V" | "H" | "S" | "C";

export interface Issue {
  id: string;
  state: IssueState;
  evidence?: Evidence;
  tags: string[];
  // When its text was written, and at which commit.
  text: string;
  written?: number;
  commit?: string;
  objectives: string[];
}

export interface IssueGroup {
  id: string;
  title: string;
  notes?: string;
  objectives: string[];
  issues: Issue[];
}

export interface IssueModule {
  id: string;
  title: string;
  notes?: string;
  objectives: string[];
  issues: Issue[];
  groups: IssueGroup[];
  updatedAt: number;
}

// A module file the server could not read.
export interface BrokenIssueModule {
  id: string;
  error: string;
}

export type IssueModules = Array<IssueModule | BrokenIssueModule>;

export interface Project {
  hostId?: string;
  id: string;
  name: string;
  root: string;
  folders?: { hostId: string; path: string }[];
  leadWorkspaceId: string | null;
  createdAt: number;
  // Filed away: listed apart in the sidebar.
  archivedAt?: number | null;
  objectives: Array<Objective | BrokenObjective>;
  taskProject?: true;
}

export interface Message {
  widget?: Widget;
  id: string;
  kind: "user" | "agent" | "system";
  agentId: string | null;
  content: string;
  timestamp: number;
  status: "streaming" | "done" | "error" | "queued";
  events?: StreamEvent[];
  turnId?: string;
  images?: MessageImage[];
  forwardRef?: ForwardRef;
  recipientId?: string;
  queuedFor?: string;
  // Handed to the agent's running turn (Codex steer): no taking it back.
  steering?: boolean;
  // Sent by another session, not the user: the project's lead, one of its
  // sessions, or another project's lead (peer, named by its project).
  from?: MessageOrigin;
  effort?: string;
  fast?: boolean;
  // The model the turn ran on; an agent's model can change mid-session.
  model?: string;
  context?: ContextUsage;
  thinking?: ThinkingStats;
  // History pages arrive as summaries; full events load on first expand.
  detail?: "summary";
  // A thinking block streaming in right now, and when it started (client
  // clock). Client-only: the finished block arrives as a "thinking" event.
  liveThinking?: string;
  liveThinkingSince?: number;
}

export interface AgentInfo {
  id: string;
  name: string;
  model: string;
  avatar: string;
  color: string;
  isDefault: boolean;
  busy?: boolean;
  state?: RunState;
  // Transient label of what the agent is doing (compacting, a long tool...).
  activity?: string | null;
  // Current reasoning effort level, when the model supports one.
  effort?: string | null;
  // The levels /effort takes for its model.
  effortLevels?: string[];
  // Fast mode on (/fast) and the Codex goal being pursued (/goal).
  fast?: boolean;
  goal?: string | null;
  // Background work the agent is waiting on (background Bash, subagents,
  // Monitor); the CLI reports back on its own when it finishes.
  backgroundTasks?: BackgroundTask[];
  account?: string;
  // Context occupancy at the end of its last turn, when known.
  context?: ContextUsage | null;
  // The scheduled wake-up it sleeps until.
  wake?: { at: number; reason: string } | null;
}

export interface BackgroundTask {
  id: string;
  type: string;
  description: string;
  since: number;
}

export interface HostInfo {
  shares?: import("agent-team-wire/protocol/shares").ShareInfo[];
  metrics?: DeviceMetrics;
  commands?: CommandInfo[];
  accounts?: string[];
  defaultAccount?: string | null;
  quota?: QuotaEntry[];
  models?: ModelOption[];
  id: string;
  label: string;
  type: "local" | "remote";
  connected: boolean;
  reconnects?: number;
  taskChat?: boolean;
  codexOnly?: boolean;
  pdfImages?: boolean;
  peerPool?: 1;
  peerMedia?: true;
}

export interface HostConfig {
  label: string;
  type: "local" | "remote";
}

// Set before the page reloads itself for a new build: nobody asked for that
// load, so it is no sign that someone is at the screen.
export const AUTO_RELOAD = "agentTeamAutoReload";

export interface Workspace {
  view?: WorkspaceView;
  id: string;
  name: string;
  project: string;
  hostId: string;
  portable?: boolean;
  cwd: string;
  git?: GitInfo | null;
  pr?: PrInfo | null;
  agents: AgentInfo[];
  messages: Message[];
  createdAt: number;
  lastMessageAt?: number;
  archivedAt?: number | null;
  projectLink?: ProjectLink;
  // A worker stopped on the user's reply (its task asked them something).
  awaitsUser?: boolean;
  task?: true;
  // Messages since any client last showed the session (the server counts).
  unread?: number;
  // Client only: bumped each time a client marks the session seen.
  seenTick?: number;
  hasMore?: boolean;
  messagesLoaded?: boolean;
  // An older page has been requested and not yet arrived.
  loadingOlder?: boolean;
  latestPageTick?: number;
  detailRequests?: ReadonlyMap<string, symbol>;
}

export interface QuotaWindow {
  utilization: number;
  resetsAt: number;
}

export interface QuotaEntry {
  label: string;
  // Absent: a Claude login (a server from before it was sent).
  source?: "claude" | "codex" | "agy" | "qoder";
  credits?: { remaining: number; total: number; resetsAt?: number };
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
  fetchedAt: number;
}

export interface DeviceMetrics {
  cpuUsage: number;
  memTotal: number;
  memUsed: number;
}

export interface SystemStatus extends DeviceMetrics {
  osName: string;
  osArch: string;
  cpuModel: string;
  cpuCores: number;
  uptime: number;
  hostname: string;
  quota: QuotaEntry[];
}

export interface AgentPreset {
  name: string;
  avatar: string;
  color: string;
}

export interface ModelOption {
  id: string;
  label: string;
  backend: "claude" | "codex" | "cursor" | "agy" | "qoder";
  // The effort levels it takes (none: it takes none), and the one it runs at
  // when none is chosen (`effort` the panel sets, else the backend's own).
  effortLevels?: string[];
  effort?: string;
  defaultEffort?: string;
}

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
}

export interface SearchHit {
  workspaceId: string;
  workspaceName: string;
  messageId: string;
  timestamp: number;
  snippet: string;
}

function resolveWsUrl(): string {
  const loc = window.location;
  if (loc.port === "5173" || loc.port === "9800") {
    return `ws://${loc.hostname}:9800`;
  }
  const proto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${loc.host}${loc.pathname}`;
}

export type TaskSearch = {
  pdf?: {
    state: "sending" | "extracting" | "done" | "failed";
    destination: string;
    device: string;
    path: string;
    result?: PdfResult;
  };
  hostId: string;
  projectId?: string;
  workspaceId: string;
  agentId: string;
  requestId: number;
  targets: SearchGrant["targets"];
  runs: (SearchRun & { retained?: boolean })[];
  state: "ready" | "searching" | "done" | "requesting";
};

export function useServer() {
  const managedCenter = import.meta.env.MODE === "cloudflare";
  const androidWebView = typeof window !== "undefined" && "arteamNative" in window;
  const signingOut = useRef(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const [projects, setProjects] = useState<Project[]>([]);
  // By project; a project with no issues has no entry.
  const [issues, setIssues] = useState<Record<string, IssueModules>>({});
  const [initialized, setInitialized] = useState(false);
  const [permissions, setPermissions] = useState<PermissionsState>();
  const [permissionsError, setPermissionsError] = useState<string>();
  const [permissionsEnabled, setPermissionsEnabled] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const [presets, setPresets] = useState<AgentPreset[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [refreshingModels, setRefreshingModels] = useState<Record<string, boolean>>({});
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [pluginsEnabled, setPluginsEnabled] = useState(false);
  const [pluginStates, setPluginStates] = useState<Record<string, z.infer<typeof pluginState>>>({});
  const [pluginChange, setPluginChange] = useState<{ projectId?: string; workspaceId?: string }>();
  const [pluginWebApps, setPluginWebApps] = useState<Record<string, WebAppResponse>>({});
  const [pluginActionReplies, setPluginActionReplies] = useState<
    Record<string, z.infer<typeof widgetActionReply>>
  >({});
  const pluginReplyListeners = useRef(
    new Set<(reply: z.infer<typeof widgetActionReply> | PluginFetchReply) => void>(),
  );
  const subscribePluginReply = useCallback(
    (listener: (reply: z.infer<typeof widgetActionReply> | PluginFetchReply) => void) => {
      pluginReplyListeners.current.add(listener);
      return () => {
        pluginReplyListeners.current.delete(listener);
      };
    },
    [],
  );
  const [accounts, setAccounts] = useState<string[]>([]);
  const [defaultAccount, setDefaultAccountState] = useState<string | null>(null);
  const [hosts, setHosts] = useState<HostInfo[]>([]);
  const [hostConfigs, setHostConfigs] = useState<Record<string, HostConfig>>({});
  const [systemStatus, setSystemStatus] = useState<
    SystemStatus | Pick<SystemStatus, "quota"> | null
  >(null);
  const [archiveAfterDays, setArchiveAfterDays] = useState<number>(0);
  const [taskSearch, setTaskSearch] = useState<TaskSearch | null>(null);
  const nextSearch = useRef(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<{ query: string; hits: SearchHit[] }>({
    query: "",
    hits: [],
  });
  const latestSearch = useRef<string>(undefined);
  const latestDir = useRef<{ prefix: string; hostId?: string }>(undefined);
  const [dirSuggestions, setDirSuggestions] = useState<{
    hostId?: string;
    prefix: string;
    dirs: string[];
  }>({
    prefix: "",
    dirs: [],
  });
  const [worktrees, setWorktrees] = useState<
    Record<string, { cwd: string; worktrees: WorktreeEntry[] }>
  >({});
  const [outbox] = useState(() => new Outbox(setLastError));
  const ready = useRef<{ socket: WebSocket; sendAck: boolean; browserVisibility: boolean } | null>(
    null,
  );
  const [delivery] = useState(() => new Delivery(setLastError));
  const wsRef = useRef<WebSocket | null>(null);
  const [surfaceCenter] = useState(createSurfaceCenter);
  const demo = useRef<AbortController | null>(null);
  useEffect(() => () => demo.current?.abort(), []);
  const buildIdRef = useRef<string | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Pending liveness probe; cleared by any frame from the server.
  const probeRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Sends waiting for the pending probe's verdict.
  const probeWaitersRef = useRef<Array<() => void>>([]);
  const sentDetails = useRef<{ socket: WebSocket; requests: Set<symbol> } | null>(null);

  const settleProbe = useCallback(() => {
    clearTimeout(probeRef.current);
    probeRef.current = undefined;
    const waiters = probeWaitersRef.current;
    probeWaitersRef.current = [];
    for (const wake of waiters) wake();
  }, []);

  const pendingEventsRef = useRef<PendingEvent[]>([]);
  const scheduledFlushRef = useRef<{ hidden: boolean; cancel: () => void } | null>(null);

  // Applies every stream event received so far. Snapshot replies (a page,
  // details, a transcript, message_done) call it first: the server's copy
  // already contains those events, applying them after it would repeat them.
  const flushStreamEvents = useCallback(() => {
    scheduledFlushRef.current?.cancel();
    scheduledFlushRef.current = null;
    const batch = pendingEventsRef.current;
    if (batch.length === 0) return;
    pendingEventsRef.current = [];
    setWorkspaces((prev) => applyStreamBatch(prev, batch));
  }, []);

  const scheduleFlush = useCallback(() => {
    const hidden = document.visibilityState === "hidden";
    const scheduled = scheduledFlushRef.current;
    if (scheduled?.hidden === hidden) return;
    scheduled?.cancel();
    if (hidden) {
      const timer = setTimeout(flushStreamEvents, HIDDEN_FLUSH_MS);
      scheduledFlushRef.current = { hidden, cancel: () => clearTimeout(timer) };
    } else {
      const frame = requestAnimationFrame(flushStreamEvents);
      scheduledFlushRef.current = { hidden, cancel: () => cancelAnimationFrame(frame) };
    }
  }, [flushStreamEvents]);

  const handleServerMessage = useCallback(
    (msg: Record<string, unknown>) => {
      switch (msg.type) {
        case "permissions_state":
          setPermissions(msg as unknown as PermissionsState);
          setPermissionsEnabled(true);
          break;
        case "permissions_error":
          setPermissionsError(String(msg.message));
          break;
        case "task_pdf_status": {
          const state = msg.state;
          if (state !== "failed" && state !== "extracting" && state !== "done") break;
          setTaskSearch((prev) => {
            if (
              !prev?.pdf ||
              prev.requestId !== msg.requestId ||
              prev.pdf.destination !== msg.destination ||
              prev.pdf.state === "failed" ||
              prev.pdf.state === "done"
            )
              return prev;
            const result = state === "done" ? (msg.result as PdfResult) : undefined;
            return { ...prev, pdf: { ...prev.pdf, state, result } };
          });
          break;
        }
        case "task_search_status": {
          if (msg.requestId !== nextSearch.current) break;
          if (msg.state === "failed")
            setLastError(
              typeof msg.error === "string" ? msg.error : "Search permission unavailable",
            );
          setTaskSearch((prev) => {
            if (
              !prev ||
              prev.workspaceId !== msg.workspaceId ||
              prev.agentId !== msg.agentId ||
              prev.requestId !== msg.requestId ||
              prev.state === "done"
            )
              return prev;
            if (msg.state === "ready" || msg.state === "searching" || msg.state === "done") {
              const update = (msg.runs ?? []) as SearchRun[];
              return {
                ...prev,
                state: msg.state,
                runs: prev.targets.flatMap<TaskSearch["runs"][number]>(({ device }) => {
                  const previous = prev.runs.find((run) => run.device === device);
                  if (previous?.retained) return previous;
                  const current = update.find((run) => run.device === device);
                  if (msg.state === "done" && (!current || current.status === "running"))
                    return { device, status: "failed" };
                  return current ?? previous ?? [];
                }),
              };
            }
            const retained = prev.runs.filter((run) => run.retained);
            if (retained.length && (msg.state === "failed" || msg.state === "closed"))
              return {
                ...prev,
                state: "done",
                runs: prev.targets.map(
                  ({ device }) =>
                    retained.find((run) => run.device === device) ?? { device, status: "failed" },
                ),
              };
            return null;
          });
          break;
        }
        case "init": {
          setTaskSearch(null);
          setInitialized(true);
          const buildId = msg.buildId as string | undefined;
          if (buildId && buildIdRef.current && buildIdRef.current !== buildId) {
            // The server was redeployed while we were connected; pick up the
            // new bundle instead of running stale code against it.
            try {
              sessionStorage.setItem(AUTO_RELOAD, "1");
            } catch {}
            window.location.reload();
            return;
          }
          if (buildId) buildIdRef.current = buildId;
          const incoming = msg.workspaces as Workspace[];
          setWorkspaces((prev) => {
            if (prev.length === 0) return incoming;
            const prevMap = new Map(prev.map((w) => [w.id, w]));
            return incoming.map((w) => {
              const existing = prevMap.get(w.id);
              const kept = existing?.seenTick ? { ...w, seenTick: existing.seenTick } : w;
              if (existing?.messagesLoaded && !(w.archivedAt && !existing.archivedAt)) {
                return {
                  ...kept,
                  messages: existing.messages,
                  messagesLoaded: true,
                  hasMore: existing.hasMore,
                  latestPageTick: existing.latestPageTick,
                  detailRequests: existing.detailRequests,
                };
              }
              return kept;
            });
          });
          const config = msg.config as {
            presets: AgentPreset[];
            models: ModelOption[];
            commands: CommandInfo[];
            hosts: Record<string, HostConfig>;
          };
          setPresets(config.presets);
          setModels(config.models);
          setRefreshingModels({});
          const cfgExtra = config as unknown as {
            accounts?: string[];
            defaultAccount?: string | null;
            archiveAfterDays?: number;
            capabilities?: { projectPlugins?: boolean };
          };
          setPluginsEnabled(cfgExtra.capabilities?.projectPlugins === true);
          setPluginStates({});
          setPluginWebApps({});
          setPluginActionReplies({});
          setAccounts(cfgExtra.accounts ?? []);
          setDefaultAccountState(cfgExtra.defaultAccount ?? null);
          setArchiveAfterDays(cfgExtra.archiveAfterDays ?? 0);
          if (config.commands) setCommands(config.commands);
          if (config.hosts) setHostConfigs(config.hosts);
          if (msg.hosts) setHosts(msg.hosts as HostInfo[]);
          setProjects((msg.projects as Project[] | undefined) ?? []);
          setIssues((msg.issues as Record<string, IssueModules> | undefined) ?? {});
          break;
        }

        case "plugin_state": {
          const state = pluginState.safeParse(msg).data;
          if (state) setPluginStates((prev) => ({ ...prev, [state.workspaceId]: state }));
          break;
        }
        case "plugin_changed": {
          const workspaceId = typeof msg.workspaceId === "string" ? msg.workspaceId : undefined;
          if (workspaceId)
            setPluginStates(({ [workspaceId]: _previous, ...remaining }) => remaining);
          setPluginChange({
            projectId: typeof msg.projectId === "string" ? msg.projectId : undefined,
            workspaceId,
          });
          break;
        }
        case "plugin_web_app": {
          const app = webAppResponse.safeParse(msg).data;
          if (app) setPluginWebApps((prev) => ({ ...prev, [app.workspaceId]: app }));
          break;
        }
        case "widget_action_reply":
        case "widget_action_error": {
          const response = widgetActionReply.safeParse(msg).data;
          if (response) {
            setPluginActionReplies((prev) => ({ ...prev, [response.workspaceId]: response }));
            for (const listener of pluginReplyListeners.current) listener(response);
          }
          break;
        }
        case "plugin_fetch_reply":
        case "plugin_fetch_error": {
          const response = pluginFetchReply.safeParse(msg).data;
          if (response) {
            for (const listener of pluginReplyListeners.current) listener(response);
          }
          break;
        }
        case "widget_patch": {
          const patch = widgetPatch.safeParse(msg).data;
          if (!patch) break;
          const { workspaceId, widget, messageId } = patch;
          if (messageId)
            setWorkspaces((prev) =>
              prev.map((w) =>
                w.id === workspaceId
                  ? {
                      ...w,
                      messages: w.messages.map((m) =>
                        m.id === messageId &&
                        m.widget?.id === widget.id &&
                        m.widget.revision < widget.revision
                          ? { ...m, widget }
                          : m,
                      ),
                    }
                  : w,
              ),
            );
          else
            setPluginStates((prev) => {
              const state = prev[workspaceId];
              if (state?.view?.id !== widget.id || state.view.revision >= widget.revision)
                return prev;
              return { ...prev, [workspaceId]: { ...state, view: widget } };
            });
          break;
        }
        case "workspace_updated": {
          const info = msg.workspace as Workspace;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === info.id
                ? {
                    ...info,
                    messages: w.messages,
                    messagesLoaded: w.messagesLoaded,
                    hasMore: w.hasMore,
                    loadingOlder: w.loadingOlder,
                    seenTick: w.seenTick,
                    latestPageTick: w.latestPageTick,
                    detailRequests: w.detailRequests,
                  }
                : w,
            ),
          );
          break;
        }

        case "workspace_seen": {
          const wsId = msg.workspaceId as string;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId ? { ...w, unread: 0, seenTick: (w.seenTick ?? 0) + 1 } : w,
            ),
          );
          break;
        }

        case "workspace_worktrees": {
          const wsId = msg.workspaceId as string;
          setWorktrees((prev) => ({
            ...prev,
            [wsId]: {
              cwd: typeof msg.cwd === "string" ? msg.cwd : "",
              worktrees: Array.isArray(msg.worktrees) ? (msg.worktrees as WorktreeEntry[]) : [],
            },
          }));
          break;
        }

        case "project_deleted":
          setProjects((prev) => prev.filter((p) => p.id !== msg.projectId));
          setIssues((prev) =>
            Object.fromEntries(Object.entries(prev).filter(([id]) => id !== msg.projectId)),
          );
          break;

        case "project_issues":
          setIssues((prev) => ({
            ...prev,
            [msg.projectId as string]: msg.modules as IssueModules,
          }));
          break;

        case "project_updated": {
          const project = msg.project as Project;
          setProjects((prev) =>
            prev.some((p) => p.id === project.id)
              ? prev.map((p) => (p.id === project.id ? project : p))
              : [...prev, project],
          );
          break;
        }

        case "hosts_update":
          setHosts((prev) =>
            (msg.hosts as HostInfo[]).map((host) => {
              const old = prev.find((h) => h.id === host.id);
              const reconnects = (old?.reconnects ?? 0) + Number(host.connected && !old?.connected);
              return reconnects ? { ...host, reconnects } : host;
            }),
          );
          break;

        case "models_refreshed": {
          const hostId = typeof msg.hostId === "string" ? msg.hostId : "";
          setRefreshingModels((prev) => {
            if (!hostId) return Object.keys(prev).length ? {} : prev;
            if (!prev[hostId]) return prev;
            const next = { ...prev };
            delete next[hostId];
            return next;
          });
          break;
        }

        case "commands_update":
          setCommands(msg.commands as CommandInfo[]);
          break;

        case "workspace_messages": {
          const wsId = msg.workspaceId as string;
          const incoming = msg.messages as Message[];
          const hasMore = msg.hasMore as boolean;
          // Set on older-page replies; null/absent on a fetch of the newest page.
          const before = (msg.before as number | null | undefined) ?? null;
          flushStreamEvents();
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              if (!w.messagesLoaded) {
                // An older page for a history that was dropped since (archived)
                // is not a first page.
                if (before != null) return w;
                return {
                  ...w,
                  messages: incoming,
                  hasMore,
                  messagesLoaded: true,
                  loadingOlder: false,
                  latestPageTick: (w.latestPageTick ?? 0) + 1,
                };
              }
              if (before != null) {
                // Asked for before a resync replaced the list: prepending it
                // now would put it in the wrong place.
                if (before !== w.messages[0]?.timestamp) return w;
                const existingIds = new Set(w.messages.map((m) => m.id));
                const newMsgs = incoming.filter((m) => !existingIds.has(m.id));
                return {
                  ...w,
                  messages: [...newMsgs, ...w.messages],
                  hasMore,
                  loadingOlder: false,
                };
              }
              // Newest page again (reconnect resync): reconcile in place so
              // turns that finished while we were away stop showing as live.
              const messages = mergeLatestPage(w.messages, incoming);
              const detailRequests = new Map<string, symbol>();
              for (const message of messages) {
                const existing = w.detailRequests?.get(message.id);
                if (message.detail === "summary" && existing)
                  detailRequests.set(message.id, existing);
              }
              for (const id of downgradedMessageIds(w.messages, messages)) {
                detailRequests.set(id, Symbol());
              }
              const keptOlder = messages.length > incoming.length;
              return {
                ...w,
                messages,
                detailRequests,
                latestPageTick: (w.latestPageTick ?? 0) + 1,
                hasMore: keptOlder ? w.hasMore : hasMore,
                loadingOlder: w.loadingOlder && w.messages[0]?.timestamp === messages[0]?.timestamp,
              };
            }),
          );
          break;
        }

        case "workspace_created":
          setWorkspaces((prev) => [...prev, msg.workspace as Workspace]);
          break;

        case "workspace_deleted": {
          const workspaceId = msg.workspaceId as string;
          setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));
          setPluginStates(({ [workspaceId]: _state, ...remaining }) => remaining);
          setPluginWebApps(({ [workspaceId]: _app, ...remaining }) => remaining);
          setPluginActionReplies(({ [workspaceId]: _reply, ...remaining }) => remaining);
          setWorktrees(({ [workspaceId]: _wt, ...remaining }) => remaining);
          break;
        }

        case "agent_added": {
          const wsId = msg.workspaceId as string;
          const agent = msg.agent as AgentInfo;
          setWorkspaces((prev) =>
            prev.map((w) => (w.id === wsId ? { ...w, agents: [...w.agents, agent] } : w)),
          );
          break;
        }

        case "agent_updated": {
          const wsId = msg.workspaceId as string;
          const agent = msg.agent as AgentInfo;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    agents: w.agents.map((a) => (a.id === agent.id ? { ...a, ...agent } : a)),
                  }
                : w,
            ),
          );
          break;
        }

        case "agent_removed": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId ? { ...w, agents: w.agents.filter((a) => a.id !== agentId) } : w,
            ),
          );
          break;
        }

        case "new_message": {
          const wsId = msg.workspaceId as string;
          const message = msg.message as Message;
          delivery.echo(wsId, message);
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    messages: [...w.messages, message],
                    lastMessageAt: message.timestamp,
                    unread: (w.unread ?? 0) + 1,
                  }
                : w,
            ),
          );
          break;
        }

        case "stream_event": {
          if (!msg.event) break;
          pendingEventsRef.current.push({
            wsId: msg.workspaceId as string,
            messageId: msg.messageId as string,
            event: msg.event as StreamEvent,
          });
          scheduleFlush();
          break;
        }

        case "message_done": {
          const wsId = msg.workspaceId as string;
          const messageId = msg.messageId as string;
          const status = msg.status as Message["status"];
          const content = msg.content as string;
          const events = msg.events as StreamEvent[] | undefined;
          const context = msg.context as ContextUsage | undefined;
          const effort = msg.effort as string | undefined;
          const thinking = msg.thinking as ThinkingStats | undefined;
          // The completion payload strips subagent transcripts, so events
          // still waiting for a frame must land first or the live tail is lost.
          flushStreamEvents();
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              return {
                ...w,
                messages: w.messages.map((m) => {
                  if (m.id !== messageId) return m;
                  const merged = events ? mergeDetailEvents(m.events, events) : undefined;
                  return {
                    ...withoutLiveThinking(m),
                    status,
                    content,
                    ...(merged ? { events: merged } : {}),
                    ...(context ? { context } : {}),
                    ...(effort ? { effort } : {}),
                    ...(thinking ? { thinking } : {}),
                  };
                }),
              };
            }),
          );
          break;
        }

        case "agent_busy": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    agents: w.agents.map((a) => (a.id === agentId ? { ...a, busy: true } : a)),
                  }
                : w,
            ),
          );
          break;
        }

        case "agent_idle": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    agents: w.agents.map((a) => (a.id === agentId ? { ...a, busy: false } : a)),
                  }
                : w,
            ),
          );
          break;
        }

        case "agent_activity": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          const activity = (msg.activity as string | null) ?? null;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    agents: w.agents.map((a) => (a.id === agentId ? { ...a, activity } : a)),
                  }
                : w,
            ),
          );
          break;
        }

        case "agent_context": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          const context = msg.context as ContextUsage;
          const messageId = msg.messageId as string | undefined;
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              return {
                ...w,
                agents: w.agents.map((a) => (a.id === agentId ? { ...a, context } : a)),
                ...(messageId
                  ? {
                      messages: w.messages.map((m) => (m.id === messageId ? { ...m, context } : m)),
                    }
                  : {}),
              };
            }),
          );
          break;
        }

        case "workspace_archived": {
          const wsId = msg.workspaceId as string;
          const archivedAt = msg.archivedAt as number;
          // The server dropped the history; forget ours so reopening reloads.
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? {
                    ...w,
                    archivedAt,
                    messages: [],
                    messagesLoaded: false,
                    hasMore: false,
                    detailRequests: undefined,
                  }
                : w,
            ),
          );
          break;
        }

        case "workspace_unarchived": {
          const wsId = msg.workspaceId as string;
          setWorkspaces((prev) =>
            prev.map((w) => (w.id === wsId ? { ...w, archivedAt: null } : w)),
          );
          break;
        }

        case "message_details": {
          const wsId = msg.workspaceId as string;
          const messageId = msg.messageId as string;
          const events = msg.events as StreamEvent[];
          flushStreamEvents();
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              const detailRequests = new Map(w.detailRequests);
              detailRequests.delete(messageId);
              return {
                ...w,
                detailRequests,
                messages: w.messages.map((m) =>
                  m.id === messageId
                    ? { ...m, events: mergeDetailEvents(m.events, events), detail: undefined }
                    : m,
                ),
              };
            }),
          );
          break;
        }

        case "subagent_events": {
          const wsId = msg.workspaceId as string;
          const messageId = msg.messageId as string;
          const taskId = msg.taskId as string;
          const saEvents = msg.events as StreamEvent[];
          flushStreamEvents();
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              return {
                ...w,
                messages: w.messages.map((m) => {
                  if (m.id !== messageId || !m.events) return m;
                  return {
                    ...m,
                    events: m.events.map((e) => {
                      if (e.subagent?.taskId !== taskId) return e;
                      return {
                        ...e,
                        subagent: { ...e.subagent, events: saEvents, eventCount: saEvents.length },
                      };
                    }),
                  };
                }),
              };
            }),
          );
          break;
        }

        case "workspace_git_update": {
          const wsId = msg.workspaceId as string;
          const git = (msg.git as GitInfo | null) ?? null;
          const pr = (msg.pr as PrInfo | null) ?? null;
          setWorkspaces((prev) => prev.map((w) => (w.id === wsId ? { ...w, git, pr } : w)));
          break;
        }

        case "agent_state": {
          const wsId = msg.workspaceId as string;
          const agentId = msg.agentId as string;
          const state = msg.state as RunState;
          setWorkspaces((prev) =>
            prev.map((w) =>
              w.id === wsId
                ? { ...w, agents: w.agents.map((a) => (a.id === agentId ? { ...a, state } : a)) }
                : w,
            ),
          );
          break;
        }

        case "message_removed": {
          const wsId = msg.workspaceId as string;
          const messageId = msg.messageId as string;
          setWorkspaces((prev) =>
            prev.map((w) => {
              if (w.id !== wsId) return w;
              const detailRequests = new Map(w.detailRequests);
              detailRequests.delete(messageId);
              return {
                ...w,
                detailRequests,
                messages: w.messages.filter((m) => m.id !== messageId),
              };
            }),
          );
          break;
        }

        case "config_update":
          setAccounts((msg.accounts as string[]) ?? []);
          setDefaultAccountState((msg.defaultAccount as string | null) ?? null);
          break;

        case "default_account":
          setDefaultAccountState((msg.account as string | null) ?? null);
          break;

        case "search_results":
          if (latestSearch.current !== undefined && msg.query !== latestSearch.current) break;
          setSearchResults({ query: msg.query as string, hits: msg.hits as SearchHit[] });
          break;

        case "dirs":
          if (
            latestDir.current &&
            (msg.prefix !== latestDir.current.prefix ||
              (msg.hostId && latestDir.current.hostId && msg.hostId !== latestDir.current.hostId))
          )
            break;
          setDirSuggestions({
            hostId: msg.hostId as string | undefined,
            prefix: msg.prefix as string,
            dirs: msg.dirs as string[],
          });
          break;

        case "system_status":
          setSystemStatus({
            osName: msg.osName as string,
            osArch: msg.osArch as string,
            cpuModel: msg.cpuModel as string,
            cpuCores: msg.cpuCores as number,
            cpuUsage: msg.cpuUsage as number,
            memTotal: msg.memTotal as number,
            memUsed: msg.memUsed as number,
            uptime: msg.uptime as number,
            hostname: msg.hostname as string,
            quota: (msg.quota as QuotaEntry[]) ?? [],
          });
          break;

        case "pong":
          // Answer to a liveness probe; receipt alone clears the timer.
          break;

        case "error":
          delivery.unscopedError();
          console.error("[server]", msg.message);
          setLastError(String(msg.message));
          break;
      }
    },
    [delivery, flushStreamEvents, scheduleFlush],
  );

  useEffect(() => {
    const socket = wsRef.current;
    if (!socket || ready.current?.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    const previous =
      sentDetails.current?.socket === socket ? sentDetails.current.requests : undefined;
    const requests = new Set<symbol>();
    for (const w of workspaces) {
      for (const [messageId, token] of w.detailRequests ?? []) {
        if (!previous?.has(token)) {
          socket.send(
            JSON.stringify({ type: "load_message_details", workspaceId: w.id, messageId }),
          );
        }
        requests.add(token);
      }
    }
    sentDetails.current = { socket, requests };
  }, [connectionGeneration, workspaces]);

  const markDisconnected = useCallback(() => {
    setTaskSearch(null);
    setPermissions(undefined);
    setPermissionsError(undefined);
    setConnected(false);
    setRefreshingModels({});
    setSystemStatus((prev) => prev && { quota: prev.quota });
    setHosts((prev) =>
      prev.some((h) => h.metrics)
        ? prev.map((h) => (h.metrics ? { ...h, metrics: undefined } : h))
        : prev,
    );
  }, []);

  const connect = useCallback((): WebSocket => {
    const ws = new WebSocket(resolveWsUrl());
    wsRef.current = ws;
    ready.current = null;
    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      setConnectionGeneration((generation) => generation + 1);
      setConnected(true);
    };
    ws.onclose = (event) => {
      // A socket we already gave up on (failed probe) must not schedule a
      // second reconnect on top of the replacement.
      if (wsRef.current !== ws) return;
      surfaceCenter.down(ws);
      markDisconnected();
      wsRef.current = null;
      delivery.cancel();
      settleProbe();
      const signIn = () => {
        signingOut.current = true;
        clearTimeout(reconnectRef.current);
        window.location.replace("/login");
      };
      if (managedCenter && event?.code === 1008) return signIn();
      if (androidWebView && document.visibilityState === "hidden") return;
      if (managedCenter && event?.code === 1006 && !ready.current) {
        // A rejected handshake hides the HTTP status from the WebSocket client.
        void fetch("/", { headers: { Accept: "text/html" }, redirect: "manual", cache: "no-store" })
          .then((response) => {
            if (!wsRef.current && response.type === "opaqueredirect") signIn();
          })
          .catch(() => {});
      }
      reconnectRef.current = setTimeout(() => {
        if (!androidWebView || document.visibilityState !== "hidden") connect();
      }, RECONNECT_DELAY_MS);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      if (wsRef.current !== ws) return;
      settleProbe();
      const msg = JSON.parse(e.data as string) as Record<string, unknown>;
      if (msg.type === "init") {
        const config = msg.config as {
          capabilities?: { sendAck?: boolean; browserVisibility?: boolean; permissions?: boolean };
        };
        ready.current = {
          socket: ws,
          sendAck: config.capabilities?.sendAck === true,
          browserVisibility: androidWebView && config.capabilities?.browserVisibility === true,
        };
        if (ready.current.browserVisibility && document.visibilityState === "hidden") {
          ws.send(JSON.stringify({ type: "browser_visibility", visible: false }));
        }
        handleServerMessage(msg);
        surfaceCenter.up(ws);
        setPermissionsEnabled(config.capabilities?.permissions === true);
        if (config.capabilities?.permissions === true)
          ws.send(JSON.stringify({ type: "permissions_list" } satisfies PermissionRequest));
        return;
      }
      if (surfaceCenter.receive(ws, msg)) {
        if (
          msg.type === "surface_error" &&
          msg.operation !== "surface_watch" &&
          typeof msg.message === "string"
        )
          setLastError(msg.message);
        return;
      }
      if (msg.type === "send_ack") delivery.acknowledge(msg);
      else handleServerMessage(msg);
    };
    return ws;
  }, [
    androidWebView,
    delivery,
    handleServerMessage,
    managedCenter,
    markDisconnected,
    settleProbe,
    surfaceCenter,
  ]);

  // Gives `ws` PROBE_TIMEOUT_MS to show it is alive: any frame, or for an
  // attempt still connecting, opening. Otherwise it is replaced by a new
  // attempt under the same deadline, since an attempt can hang in CONNECTING
  // for minutes after a network switch before the browser gives up.
  const watchSocket = useCallback(
    (ws: WebSocket, connecting: boolean) => {
      const watch = (sock: WebSocket, attempt: boolean) => {
        probeRef.current = setTimeout(() => {
          const dead = wsRef.current === sock && !(attempt && sock.readyState === WebSocket.OPEN);
          if (dead) {
            wsRef.current = null;
            surfaceCenter.down(sock);
            delivery.cancel();
            sock.close();
            markDisconnected();
          }
          settleProbe();
          if (dead && (!androidWebView || document.visibilityState !== "hidden"))
            watch(connect(), true);
        }, PROBE_TIMEOUT_MS);
      };
      watch(ws, connecting);
    },
    [androidWebView, connect, delivery, markDisconnected, settleProbe, surfaceCenter],
  );

  // Check that the socket still carries traffic; reconnect right away if it
  // is gone rather than waiting for the browser to notice.
  const probe = useCallback(() => {
    if (signingOut.current) return;
    const ws = wsRef.current;
    if (!ws) {
      // Between attempts: skip the rest of the back-off.
      clearTimeout(reconnectRef.current);
      watchSocket(connect(), true);
      return;
    }
    if (probeRef.current) return;
    const state: number = ws.readyState;
    const connecting = state === WebSocket.CONNECTING;
    if (!connecting && state !== WebSocket.OPEN) return;
    if (!connecting) ws.send(JSON.stringify({ type: "ping" }));
    watchSocket(ws, connecting);
  }, [connect, watchSocket]);

  const useMock = import.meta.env.DEV && new URLSearchParams(window.location.search).has("mock");
  const useReplay =
    import.meta.env.DEV && new URLSearchParams(window.location.search).has("replay");

  useEffect(() => {
    if (useMock) {
      setWorkspaces([...MOCK_WORKSPACES, ...MOCK_PROJECT_WORKSPACES]);
      setProjects(MOCK_PROJECTS);
      setPresets(MOCK_PRESETS);
      setModels(MOCK_MODELS);
      setInitialized(true);
      setSystemStatus(MOCK_SYSTEM_STATUS);
      setConnected(true);
      return;
    }
    if (useReplay) {
      setConnected(true);
      void import("../dev/replay").then(({ startReplay }) =>
        startReplay(handleServerMessage).catch((e) => console.error("[replay]", e)),
      );
      return;
    }
    connect();
    return () => {
      clearTimeout(reconnectRef.current);
      clearTimeout(probeRef.current);
      // Detached first, or its onclose would schedule a reconnect.
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) surfaceCenter.down(ws);
      delivery.cancel(true);
      settleProbe();
      ws?.close();
    };
  }, [connect, delivery, settleProbe, useMock, useReplay, handleServerMessage, surfaceCenter]);

  useEffect(() => {
    if (useMock || useReplay) return;
    let timer =
      document.visibilityState === "hidden" ? undefined : setInterval(probe, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") probe();
    };
    const onVisibilityChange = () => {
      const hidden = document.visibilityState === "hidden";
      const connection = ready.current;
      if (connection?.browserVisibility && connection.socket.readyState === WebSocket.OPEN) {
        connection.socket.send(JSON.stringify({ type: "browser_visibility", visible: !hidden }));
      }
      if (hidden) {
        clearInterval(timer);
        timer = undefined;
        if (androidWebView) clearTimeout(reconnectRef.current);
      } else {
        timer ??= setInterval(probe, HEARTBEAT_MS);
        probe();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Back/forward cache restores and network changes bypass visibilitychange.
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("online", onVisible);
      clearInterval(timer);
    };
  }, [androidWebView, probe, useMock, useReplay]);

  const send = useCallback((data: unknown): boolean => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return false;
    wsRef.current.send(JSON.stringify(data));
    return true;
  }, []);

  return {
    permissions,
    permissionsEnabled,
    permissionsError,
    sendPermission: (request: PermissionRequest) => {
      if (ready.current?.socket !== wsRef.current || !send(request)) {
        setPermissionsError("Reconnect to manage permissions.");
        return false;
      }
      setPermissionsError(undefined);
      return true;
    },
    pluginStates,
    pluginWebApps,
    pluginActionReplies,
    subscribePluginReply,
    pluginChange,
    pluginsEnabled,
    sendPlugin: send,
    surfaceCenter,
    workspaces,
    projects,
    issues,
    connected,
    connectionGeneration,
    initialized,
    managedCenter,
    presets,
    models,
    refreshingModels,
    commands,
    hosts,
    hostConfigs,
    systemStatus,
    archiveAfterDays,
    lastError,
    clearError: useCallback(() => setLastError(null), []),
    loadMessages: useCallback(
      (wsId: string, before?: number, pageSize?: number) => {
        // Small screens get smaller first pages; scrolling back fetches more.
        const limit = pageSize ?? (before ? 50 : window.innerWidth < 768 ? 25 : 50);
        if (before) {
          setWorkspaces((prev) =>
            prev.map((w) => (w.id === wsId ? { ...w, loadingOlder: true } : w)),
          );
        }
        send({ type: "load_messages", workspaceId: wsId, before, limit });
      },
      [send],
    ),
    loadMessageDetails: useCallback((wsId: string, messageId: string) => {
      setWorkspaces((prev) =>
        prev.map((w) => {
          if (w.id !== wsId) return w;
          return { ...w, detailRequests: new Map(w.detailRequests).set(messageId, Symbol()) };
        }),
      );
    }, []),
    loadSubagentEvents: useCallback(
      (wsId: string, messageId: string, taskId: string) =>
        send({ type: "load_subagent_events", workspaceId: wsId, messageId, taskId }),
      [send],
    ),
    cancelSubagent: useCallback(
      (wsId: string, agentId: string, taskId: string) => {
        if (wsId === "replay-demo") {
          // Demo workspace exists only client-side; emulate the stop locally.
          void import("../dev/replayFixture").then(({ cancelDemoSubagent }) =>
            cancelDemoSubagent(handleServerMessage, taskId),
          );
          return;
        }
        send({ type: "cancel_subagent", workspaceId: wsId, agentId, taskId });
      },
      [send, handleServerMessage],
    ),
    startReplayDemo: useCallback(
      (onOpen: (id: string) => void) => {
        demo.current?.abort();
        const run = new AbortController();
        demo.current = run;
        void import("../dev/replayFixture")
          .then(({ startDemoReplay }) => startDemoReplay(handleServerMessage, onOpen, run.signal))
          .catch((e) => console.error("[replay-demo]", e));
      },
      [handleServerMessage],
    ),
    createWorkspace: useCallback(
      (name: string, path: string, hostId?: string, projectName?: string, projectId?: string) =>
        send({ type: "create_workspace", name, path, hostId, projectName, projectId }),
      [send],
    ),
    createProject: useCallback(
      (name: string, path: string, hostId?: string) =>
        send({ type: "create_project", name, path, hostId }),
      [send],
    ),
    taskSearch,
    extractImages: useCallback(
      (search: TaskSearch, device: string, revision: string, destination: string) => {
        const { workspaceId, agentId, requestId } = search;
        const run = search.runs.find((r) => r.device === device);
        if (requestId !== nextSearch.current || run?.status !== "done" || run.retained) return;
        const file = run.result.files.find((f) => f.revision === revision);
        if (!file) return;
        if (
          send({
            type: "extract_images",
            workspaceId,
            agentId,
            requestId,
            device,
            revision,
            destination,
            allowRead: true,
            allowExtract: true,
          })
        ) {
          setTaskSearch((prev) =>
            prev?.requestId === requestId
              ? { ...prev, pdf: { state: "sending", destination, device, path: file.path } }
              : prev,
          );
        }
      },
      [send],
    ),
    grantTaskSearch: useCallback(
      (workspaceId: string, agentId: string, targets: SearchGrant["targets"], retry = false) => {
        const task = workspacesRef.current.find((w) => w.id === workspaceId);
        if (!task?.task || task.archivedAt || !task.agents.some((a) => a.id === agentId)) return;
        const requestId = ++nextSearch.current;
        if (send({ type: "grant_task_search", workspaceId, agentId, targets, requestId }))
          setTaskSearch((prev) => {
            const keep =
              retry &&
              prev?.state === "done" &&
              prev.workspaceId === workspaceId &&
              prev.agentId === agentId
                ? prev.runs.filter((r) => !targets.some((t) => t.device === r.device))
                : [];
            const saved =
              prev?.targets.filter((t) => keep.some((r) => r.device === t.device)) ?? [];
            return {
              workspaceId,
              hostId: task.hostId,
              projectId: task.projectLink?.projectId,
              agentId,
              requestId,
              targets: [...saved, ...targets],
              state: "requesting",
              runs: keep.map((run) => ({ ...run, retained: true })),
            };
          });
        else setLastError("Reconnect to allow a search.");
      },
      [send],
    ),
    cancelTaskSearch: useCallback(() => {
      ++nextSearch.current;
      setTaskSearch(null);
      send({ type: "cancel_task_search" });
    }, [send]),
    createTask: useCallback(
      (name: string, hostId: string, model: string, projectId?: string, effort?: string) =>
        send({ type: "create_task", name, hostId, model, projectId, effort }),
      [send],
    ),
    promoteTask: useCallback(
      (workspaceId: string, name: string, path?: string) => {
        const trimmed = path?.trim();
        return send({
          type: "promote_task",
          workspaceId,
          name,
          ...(trimmed ? { path: trimmed } : {}),
        });
      },
      [send],
    ),
    bindProjectFolder: useCallback(
      (projectId: string, path: string) =>
        send({ type: "bind_project_folder", projectId, path: path.trim() }),
      [send],
    ),
    editProjectFolder: useCallback(
      (projectId: string, hostId: string, path: string, add: boolean) =>
        send({
          type: add ? "add_project_folder" : "remove_project_folder",
          projectId,
          hostId,
          path,
        }),
      [send],
    ),
    setWorkspaceCwd: useCallback(
      (workspaceId: string, path: string) =>
        send({ type: "set_workspace_cwd", workspaceId, path: path.trim() }),
      [send],
    ),
    listWorktrees: useCallback(
      (workspaceId: string) => send({ type: "list_worktrees", workspaceId }),
      [send],
    ),
    refreshWorkspaceGit: useCallback(
      (workspaceId: string) => send({ type: "refresh_workspace_git", workspaceId }),
      [send],
    ),
    worktrees,
    renameProject: useCallback(
      (projectId: string, name: string) => send({ type: "rename_project", projectId, name }),
      [send],
    ),
    deleteProject: useCallback(
      (projectId: string) => send({ type: "delete_project", projectId }),
      [send],
    ),
    cancelQueued: useCallback(
      (wsId: string, messageId: string) =>
        send({ type: "cancel_queued", workspaceId: wsId, messageId }),
      [send],
    ),
    searchServer: useCallback(
      (query: string) => {
        latestSearch.current = query;
        return send({ type: "search", query });
      },
      [send],
    ),
    searchResults,
    listDirs: useCallback(
      (prefix: string, hostId?: string) => {
        latestDir.current = { prefix, hostId };
        return send({ type: "list_dirs", prefix, hostId });
      },
      [send],
    ),
    dirSuggestions,
    deleteWorkspace: useCallback(
      (id: string) => send({ type: "delete_workspace", workspaceId: id }),
      [send],
    ),
    addAgent: useCallback(
      (
        wsId: string,
        name: string,
        model: string,
        avatar: string,
        color: string,
        account?: string,
        effort?: string,
      ) =>
        send({ type: "add_agent", workspaceId: wsId, name, model, avatar, color, account, effort }),
      [send],
    ),
    accounts,
    defaultAccount,
    setDefaultAccount: useCallback(
      (account: string | null, hostId?: string) =>
        send({ type: "set_default_account", account, hostId }),
      [send],
    ),
    removeAgent: useCallback(
      (wsId: string, agentId: string) => send({ type: "remove_agent", workspaceId: wsId, agentId }),
      [send],
    ),
    // Resolves to whether the message went out; the caller keeps the draft
    // otherwise. A socket under probe may be dead (the phone just woke up),
    // so a send waits for the verdict rather than writing into it.
    sendMessage: useCallback(
      async (
        wsId: string,
        content: string,
        target?: string,
        images?: MessageImage[] | { files: File[]; upload: () => Promise<MessageImage[] | null> },
        quote?: { messageId: string; agentId: string | null; content: string },
        deliveryMode?: MessageDelivery,
      ): Promise<boolean> => {
        const socket = wsRef.current;
        const connection = ready.current;
        const available = () =>
          socket?.readyState === WebSocket.OPEN &&
          socket === wsRef.current &&
          connection === ready.current;
        const offline = () => {
          setLastError("Not connected: the message was not sent");
          return false;
        };
        if (probeRef.current) await new Promise<void>((r) => probeWaitersRef.current.push(r));
        if (!socket || connection?.socket !== socket || !available()) return offline();
        const outgoing = {
          workspaceId: wsId,
          content,
          target,
          quote,
          images: Array.isArray(images) ? images : undefined,
          ...(deliveryMode === "queue" ? { delivery: deliveryMode } : {}),
        };
        const upload = images && !Array.isArray(images) ? images : undefined;
        const sendAck =
          connection.sendAck || workspacesRef.current.find((w) => w.id === wsId)?.portable;
        const ticket = sendAck
          ? await outbox.reserve(outgoing, upload?.files ?? []).catch(() => {
              setLastError("Could not prepare this message. Check the files and try again.");
              return null;
            })
          : null;
        if (sendAck && !ticket) return false;
        if (!available()) return offline();
        const uploaded = upload ? await upload.upload() : outgoing.images;
        if (uploaded === null) return false;
        if (!available()) return offline();
        if (ticket && isExpired(ticket)) {
          setLastError("The retry period expired. Check history before sending again.");
          return false;
        }
        const accepted = await delivery.send(
          socket,
          { ...outgoing, images: uploaded },
          managedCenter && !target,
          ticket?.clientId,
        );
        if (accepted && ticket) await outbox.confirmed(ticket);
        return accepted;
      },
      [delivery, managedCenter, outbox],
    ),
    forwardMessage: useCallback(
      (wsId: string, messageId: string, targetAgentId: string) =>
        send({ type: "forward_message", workspaceId: wsId, messageId, targetAgentId }),
      [send],
    ),
    abort: useCallback(
      (wsId: string, agentId?: string) => send({ type: "abort", workspaceId: wsId, agentId }),
      [send],
    ),
    // Stop the running turn only; background tasks and wake-ups go on.
    interrupt: useCallback(
      (wsId: string, agentId?: string) => send({ type: "interrupt", workspaceId: wsId, agentId }),
      [send],
    ),
    markSeen: useCallback((wsId: string) => send({ type: "mark_seen", workspaceId: wsId }), [send]),
    cancelWakeup: useCallback(
      (wsId: string, agentId: string) =>
        send({ type: "cancel_wakeup", workspaceId: wsId, agentId }),
      [send],
    ),
    clearContext: useCallback(
      (wsId: string, agentId: string) =>
        send({ type: "clear_context", workspaceId: wsId, agentId }),
      [send],
    ),
    refreshModels: useCallback(
      (hostId?: string) => {
        if (!send({ type: "refresh_models", ...(hostId && { hostId }) })) return;
        const key = hostId ?? "";
        if (key) setRefreshingModels((prev) => ({ ...prev, [key]: true }));
      },
      [send],
    ),
    restartServer: useCallback(
      () => !managedCenter && send({ type: "restart_server" }),
      [managedCenter, send],
    ),
    archiveWorkspace: useCallback(
      (wsId: string) => send({ type: "archive_workspace", workspaceId: wsId }),
      [send],
    ),
    unarchiveWorkspace: useCallback(
      (wsId: string) => send({ type: "unarchive_workspace", workspaceId: wsId }),
      [send],
    ),
    setReporting: useCallback(
      (wsId: string, reports: boolean) =>
        send({ type: "set_reporting", workspaceId: wsId, reports }),
      [send],
    ),
    // One project's archived sessions, or (null) those in no project.
    purgeArchived: useCallback(
      (projectId: string | null) => send({ type: "purge_archived", projectId }),
      [send],
    ),
    archiveProject: useCallback(
      (projectId: string, archived: boolean) =>
        send({ type: "archive_project", projectId, archived }),
      [send],
    ),
  };
}
