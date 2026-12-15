import { LocalHost, type Host } from "../session/host";
import { Server } from "./server";

export const libraryWrites = new Set([
  "create_workspace",
  "create_project",
  "rename_project",
  "delete_project",
  "delete_workspace",
  "add_agent",
  "remove_agent",
  "send_message",
  "abort",
  "interrupt",
  "cancel_wakeup",
  "mark_seen",
  "archive_workspace",
  "unarchive_workspace",
  "purge_archived",
  "archive_project",
  "set_reporting",
  "cancel_queued",
  "cancel_subagent",
  "clear_context",
  "forward_message",
]);
const reads = new Set(["load_messages", "load_message_details", "load_subagent_events", "search"]);
const projectActions = new Set(["rename_project", "archive_project", "delete_project"]);

export class Library {
  private readonly server: Server;
  private closed = false;

  constructor(
    base: string,
    publish: (frame: Record<string, unknown>) => void,
    host: Host = new LocalHost("local", "Local"),
    pollGit = true,
  ) {
    if (host.type !== "local" || host.id !== "local") throw Error("Local host required");
    this.server = new Server(0, base, "", {
      host,
      pollGit,
      publish: (frame) => {
        if (!this.closed) publish(frame);
      },
    });
  }

  setGitPolling(enabled: boolean) {
    if (!this.closed) this.server.setLibraryGitPolling(enabled);
  }

  snapshot() {
    if (this.closed) throw Error("Library closed");
    return this.server.librarySnapshot();
  }
  apply() {
    if (!this.closed) this.server.applyLibrarySettings();
  }

  async request(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    if (this.closed) throw Error("Library closed");
    const type = body.type;
    if (typeof type !== "string" || (!libraryWrites.has(type) && !reads.has(type)))
      throw Error("Unsupported library action");
    if (body.hostId !== undefined && body.hostId !== "local") throw Error("Unknown host");
    const required = (...names: string[]) => {
      for (const key of names)
        if (typeof body[key] !== "string" || !body[key]) throw Error("Missing " + key);
    };
    if (type === "create_project" || type === "create_workspace") required("name", "path");
    else if (projectActions.has(type)) {
      required("projectId");
      if (type === "rename_project") required("name");
    } else if (type === "purge_archived") {
      if (body.projectId !== null) required("projectId");
    } else if (type !== "search") {
      required("workspaceId");
      if (type === "add_agent") required("name", "model", "avatar", "color");
      if (
        type === "remove_agent" ||
        type === "cancel_wakeup" ||
        type === "clear_context" ||
        type === "cancel_subagent"
      )
        required("agentId");
      if (type === "cancel_subagent" || type === "load_subagent_events") required("taskId");
      if (
        type === "load_message_details" ||
        type === "load_subagent_events" ||
        type === "forward_message" ||
        type === "cancel_queued"
      )
        required("messageId");
      if (type === "forward_message") required("targetAgentId");
    }
    return this.server.libraryRequest(body);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.server.close();
  }
}
