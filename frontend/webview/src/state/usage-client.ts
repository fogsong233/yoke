import {
  usageClientReply,
  usageReplyTypes,
  type FingerprintProgress,
  type FingerprintSyncOutcome,
  type FingerprintTarget,
  type FingerprintUpdate,
  type ProbeOutcome,
  type ProbeTarget,
  type UsageClientReply,
  type UsagePeriod,
  type UsageScope,
  type usageClientRequest,
} from "yoke-wire/protocol/usage";
import { requestId } from "./request-id";

export type UsageRequest = ReturnType<typeof usageClientRequest.parse>;
type Correlated = Exclude<UsageClientReply, FingerprintUpdate | FingerprintProgress>;
type RequestEnd = Correlated | "offline" | "timeout" | "cancelled";

export class UsageClient {
  private send?: (request: UsageRequest) => void;
  private readonly pending = new Map<
    string,
    { finish(value: RequestEnd): void; progress?(value: FingerprintProgress): void }
  >();
  private readonly connectionListeners = new Set<() => void>();
  private readonly passiveListeners = new Set<(update: FingerprintUpdate) => void>();
  private readonly usageListeners = new Set<(update?: FingerprintUpdate) => void>();
  private devices = new Map<string, boolean>();
  readonly connected = () => this.send !== undefined;
  readonly subscribe = (listener: () => void) => {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  };
  readonly subscribePassive = (listener: (update: FingerprintUpdate) => void) => {
    this.passiveListeners.add(listener);
    return () => {
      this.passiveListeners.delete(listener);
    };
  };
  readonly subscribeUsage = (listener: (update?: FingerprintUpdate) => void) => {
    this.usageListeners.add(listener);
    return () => {
      this.usageListeners.delete(listener);
    };
  };

  hostsChanged(hosts: readonly { id: string; connected: boolean }[]) {
    if (
      hosts.length === this.devices.size &&
      hosts.every((host) => this.devices.get(host.id) === host.connected)
    )
      return;
    this.devices = new Map(hosts.map((host) => [host.id, host.connected]));
    for (const listener of this.usageListeners) listener();
  }

  connect(send: (request: UsageRequest) => void) {
    this.send = send;
    for (const listener of this.connectionListeners) listener();
  }

  disconnect() {
    if (!this.send) return;
    this.send = undefined;
    for (const pending of this.pending.values()) pending.finish("offline");
    for (const listener of this.connectionListeners) listener();
  }

  receive(raw: unknown): boolean {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      !usageReplyTypes.has(raw.type)
    )
      return false;
    const message = usageClientReply.safeParse(raw).data;
    if (!message) return false;
    if (message.type === "fingerprint_passive") {
      for (const listener of this.passiveListeners) listener(message);
      for (const listener of this.usageListeners) listener(message);
    } else if (message.type === "fingerprint_progress") {
      this.pending.get(message.requestId)?.progress?.(message);
    } else {
      this.pending.get(message.requestId)?.finish(message);
    }
    return true;
  }

  private request(
    request: UsageRequest,
    signal: AbortSignal,
    onProgress?: (value: FingerprintProgress) => void,
  ) {
    const { requestId } = request;
    return new Promise<RequestEnd>((resolve) => {
      if (signal.aborted) return resolve("cancelled");
      const send = this.send;
      if (!send) return resolve("offline");
      const finish = (value: RequestEnd) => {
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(value);
      };
      const stop = (reason: "cancelled" | "timeout") => {
        finish(reason);
        try {
          if (
            (request.type === "fingerprint_run" || request.type === "fingerprint_sync") &&
            this.send === send
          ) {
            send({ type: "fingerprint_cancel", requestId });
          }
        } catch {
          // The server cancels an in-flight probe or sync when its socket closes.
        }
      };
      const cancel = () => stop("cancelled");
      const timeoutMs =
        request.type === "fingerprint_run"
          ? 210_000
          : request.type === "fingerprint_sync"
            ? 135_000
            : 20_000;
      const timer = setTimeout(() => stop("timeout"), timeoutMs);
      this.pending.set(requestId, {
        finish,
        progress:
          onProgress &&
          ((value) => {
            if (
              ((request.type === "fingerprint_run" && value.kind === "probe") ||
                (request.type === "fingerprint_sync" && value.kind === "sync")) &&
              request.workspaceId === value.workspaceId &&
              request.agentId === value.agentId
            )
              onProgress(value);
          }),
      });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        send(request);
      } catch {
        finish("offline");
      }
    });
  }

  async query(scope: UsageScope, window: UsagePeriod, signal: AbortSignal) {
    const reply = await this.request(
      { type: "usage_query", requestId: requestId(), scope, window },
      signal,
    );
    return typeof reply === "string"
      ? reply
      : reply.type === "usage_result"
        ? reply.result
        : "failed";
  }
  async fingerprint(target: FingerprintTarget, signal: AbortSignal) {
    const reply = await this.request(
      { type: "fingerprint_get", requestId: requestId(), ...target },
      signal,
    );
    return typeof reply !== "string" && reply.type === "fingerprint_snapshot"
      ? reply.passive
      : null;
  }
  async probe(
    target: ProbeTarget,
    signal: AbortSignal,
    onProgress?: (value: FingerprintProgress) => void,
  ): Promise<ProbeOutcome> {
    const reply = await this.request(
      { type: "fingerprint_run", requestId: requestId(), ...target },
      signal,
      onProgress,
    );
    if (typeof reply === "string") return { status: reply };
    return reply.type === "fingerprint_report" &&
      reply.workspaceId === target.workspaceId &&
      reply.agentId === target.agentId
      ? reply.outcome
      : { status: "failed" };
  }
  async syncFingerprint(
    target: FingerprintTarget,
    signal: AbortSignal,
    force?: boolean,
    onProgress?: (value: FingerprintProgress) => void,
  ): Promise<FingerprintSyncOutcome> {
    const reply = await this.request(
      {
        type: "fingerprint_sync",
        requestId: requestId(),
        ...target,
        ...(force !== undefined && { force }),
      },
      signal,
      onProgress,
    );
    if (typeof reply === "string") return { status: reply };
    return reply.type === "fingerprint_sync_result" &&
      reply.workspaceId === target.workspaceId &&
      reply.agentId === target.agentId
      ? reply.outcome
      : { status: "failed" };
  }
}
