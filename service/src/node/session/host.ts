import type { Host, HostInfo, HostSessionHandle } from "../../protocol/host";
import { ClaudeSession } from "./claude";
import type { SessionConfig, SessionState } from "../../protocol/session";
import { CodexSession } from "./codex";
import { CursorSession } from "./cursor";
import { AgySession } from "./agy";

import { QoderSession } from "./qoder";
export class LocalHost implements Host {
  readonly id: string;
  readonly label: string;
  readonly type = "local" as const;
  readonly connected = true;
  private sessions = new Map<
    string,
    ClaudeSession | CodexSession | CursorSession | AgySession | QoderSession
  >();

  constructor(id: string, label: string) {
    this.id = id;
    this.label = label;
  }

  getInfo(): HostInfo {
    return { id: this.id, label: this.label, type: this.type, connected: this.connected };
  }

  createSession(agentId: string, config: SessionConfig): HostSessionHandle {
    const session =
      config.backend === "codex"
        ? new CodexSession(config)
        : config.backend === "cursor"
          ? new CursorSession(config)
          : config.backend === "agy"
            ? new AgySession(config)
            : config.backend === "qoder"
              ? new QoderSession(config)
              : new ClaudeSession(config);
    this.sessions.set(agentId, session);
    return session;
  }

  destroySession(agentId: string): void {
    const s = this.sessions.get(agentId);
    if (s) {
      s.abort();
      this.sessions.delete(agentId);
    }
  }

  restoreSession(agentId: string, state: SessionState): HostSessionHandle {
    const session =
      state.config.backend === "codex"
        ? CodexSession.fromState(state)
        : state.config.backend === "cursor"
          ? CursorSession.fromState(state)
          : state.config.backend === "agy"
            ? AgySession.fromState(state)
            : state.config.backend === "qoder"
              ? QoderSession.fromState(state)
              : ClaudeSession.fromState(state);
    this.sessions.set(agentId, session);
    return session;
  }
}
