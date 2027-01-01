import { DeviceUnavailable } from "yoke-wire/protocol/channel";
import {
  fingerprintSyncOutcome,
  fingerprintUpdate,
  probeNodeRequest,
  probeOutcome,
  usageClientRequest,
  usageClientTypes,
  usageLibraryRequest,
  type FingerprintProgressListener,
  type FingerprintSyncOutcome,
  type FingerprintTarget,
  type FingerprintUpdate,
  type ProbeOutcome,
  type ProbeTarget,
  type UsageClientReply,
} from "yoke-wire/protocol/usage";
import type { Libraries } from "../libraries";
import type { RemoteDevice } from "yoke-wire/protocol/device";
import type { Workspace } from "../workspace/workspace";
import { aggregateUsage, mergeUsage } from "./aggregate";
import { usageWindow, type UsageLedger } from "./ledger";
import type { PricingContext } from "./prices";

type LocalAccess = {
  ledger: () => UsageLedger;
  workspace: (id: string) => Workspace | undefined;
  project: (id: string) => unknown;
  pricing?: () => PricingContext;
  probe: (
    target: ProbeTarget,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ) => Promise<ProbeOutcome>;
  syncFingerprint?: (
    target: FingerprintTarget,
    force: boolean | undefined,
    runId: string,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ) => Promise<FingerprintSyncOutcome>;
};
type LibraryRequest = ReturnType<typeof usageLibraryRequest.parse>;

function modelAt(local: LocalAccess, target: FingerprintTarget) {
  return local.workspace(target.workspaceId)?.agents.get(target.agentId)?.info.model;
}

function passive(local: LocalAccess, target: FingerprintTarget): FingerprintUpdate | null {
  const model = modelAt(local, target);
  return model ? local.ledger().latest(target, model) : null;
}

export class ProbeRequests<T extends { status: string } = ProbeOutcome> {
  private readonly running = new Map<string, AbortController>();

  cancel(id: string) {
    this.running.get(id)?.abort();
  }

  async run(
    id: string,
    lifetime: AbortSignal,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | { status: "cancelled" | "busy" | "failed" }> {
    if (lifetime.aborted) return { status: "cancelled" };
    if (this.running.size) return { status: "busy" };
    const controller = new AbortController();
    this.running.set(id, controller);
    const scope = AbortSignal.any([controller.signal, lifetime]);
    try {
      const result = await task(scope);
      return scope.aborted ? { status: "cancelled" } : result;
    } catch {
      return { status: scope.aborted ? "cancelled" : "failed" };
    } finally {
      this.running.delete(id);
    }
  }
}

export class LibraryUsage {
  private readonly requests = new ProbeRequests<ProbeOutcome>();
  private readonly syncs = new ProbeRequests<FingerprintSyncOutcome>();
  constructor(
    private readonly local: LocalAccess,
    private readonly visible: () => ReadonlySet<string>,
  ) {}
  request(request: LibraryRequest, signal: AbortSignal, onProgress?: FingerprintProgressListener) {
    const { local } = this;
    switch (request.type) {
      case "usage_query": {
        const window = usageWindow(request.window, request.now);
        return aggregateUsage(
          local.ledger().read(request.scope, window, this.visible()),
          window,
          local.pricing?.(),
        );
      }
      case "fingerprint_get":
        return passive(local, request);
      case "fingerprint_cancel":
        this.requests.cancel(request.runId);
        this.syncs.cancel(request.runId);
        return null;
      case "fingerprint_run":
        return this.requests.run(request.runId, signal, (scope) =>
          local.probe(request, request.runId, scope, (progress) => {
            if (!scope.aborted) onProgress?.(progress);
          }),
        );
      case "fingerprint_sync": {
        const sync = local.syncFingerprint;
        if (!sync) return Promise.resolve<FingerprintSyncOutcome>({ status: "unsupported" });
        return this.syncs.run(request.runId, signal, (scope) =>
          sync(request, request.force, request.runId, scope, (progress) => {
            if (!scope.aborted) onProgress?.(progress);
          }),
        );
      }
    }
  }
}

export class UsagePanel {
  private readonly requests = new WeakMap<AbortSignal, ProbeRequests<ProbeOutcome>>();
  private readonly syncs = new WeakMap<AbortSignal, ProbeRequests<FingerprintSyncOutcome>>();
  constructor(
    private readonly local: LocalAccess,
    private readonly libraries: () => Libraries | undefined,
  ) {}

  route(
    raw: unknown,
    reply: (message: UsageClientReply) => void,
    authorized: () => boolean,
    canSpend: boolean,
    lifetime: AbortSignal,
  ): Promise<void> | undefined {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      !usageClientTypes.has(raw.type)
    )
      return;
    if (!authorized()) return Promise.resolve();
    const request = usageClientRequest.parse(raw);
    const send: typeof reply = (value) => {
      if (!lifetime.aborted && authorized()) reply(value);
    };
    return this.handle(request, send, canSpend, lifetime);
  }

  private async handle(
    request: ReturnType<typeof usageClientRequest.parse>,
    send: (message: UsageClientReply) => void,
    canSpend: boolean,
    lifetime: AbortSignal,
  ) {
    const { requestId } = request;
    const { local } = this;
    const libraries = this.libraries();
    const reportProgress =
      (
        target: FingerprintTarget,
        signal: AbortSignal,
        kind: "probe" | "sync",
      ): FingerprintProgressListener =>
      (progress) => {
        if (!signal.aborted && progress.kind === kind)
          send({ type: "fingerprint_progress", ...target, requestId, ...progress });
      };
    switch (request.type) {
      case "usage_query": {
        const { scope } = request;
        const knownLocal =
          scope.kind === "session"
            ? local.workspace(scope.workspaceId)
            : scope.kind === "project"
              ? local.project(scope.projectId)
              : true;
        const knownRemote =
          scope.kind === "session"
            ? libraries?.resource(scope.workspaceId, false)
            : scope.kind === "project"
              ? libraries?.resource(scope.projectId, true)
              : false;
        if (!knownLocal && !knownRemote) {
          send({ type: "usage_result", requestId, result: "unknown-scope" });
          return;
        }
        try {
          const now = Date.now();
          const window = usageWindow(request.window, now);
          const rows = knownLocal ? local.ledger().read(scope, window) : [];
          const values = [aggregateUsage(rows, window, local.pricing?.())];
          const remote = await libraries?.usage({ ...request, now });
          if (remote) values.push(...remote.results);
          send({
            type: "usage_result",
            requestId,
            result: mergeUsage(window, values, remote?.unavailable ?? []),
          });
        } catch {
          send({ type: "usage_result", requestId, result: "failed" });
        }
        return;
      }
      case "fingerprint_get": {
        const value = libraries?.resource(request.workspaceId, false)
          ? ((await libraries?.fingerprint(request).catch(() => null)) ?? null)
          : passive(local, request);
        send({ type: "fingerprint_snapshot", requestId, passive: value });
        return;
      }
      case "fingerprint_cancel":
        this.requests.get(lifetime)?.cancel(requestId);
        this.syncs.get(lifetime)?.cancel(requestId);
        return;
      case "fingerprint_run": {
        const target = { workspaceId: request.workspaceId, agentId: request.agentId };
        const selected: ProbeTarget = {
          ...target,
          expectedModel: request.expectedModel,
          ...(request.count !== undefined && { count: request.count }),
          ...(request.strict !== undefined && { strict: request.strict }),
        };
        const runs = this.requests.get(lifetime) ?? new ProbeRequests<ProbeOutcome>();
        this.requests.set(lifetime, runs);
        const runId = crypto.randomUUID();
        const outcome = canSpend
          ? await runs.run(requestId, lifetime, (signal) =>
              libraries?.resource(request.workspaceId, false)
                ? libraries.probe(selected, runId, signal, reportProgress(target, signal, "probe"))
                : local.probe(selected, runId, signal, reportProgress(target, signal, "probe")),
            )
          : { status: "forbidden" as const };
        send({ type: "fingerprint_report", requestId, ...target, outcome });
        return;
      }
      case "fingerprint_sync": {
        const target = { workspaceId: request.workspaceId, agentId: request.agentId };
        const runs = this.syncs.get(lifetime) ?? new ProbeRequests<FingerprintSyncOutcome>();
        this.syncs.set(lifetime, runs);
        const runId = crypto.randomUUID();
        const outcome = canSpend
          ? await runs.run(requestId, lifetime, (signal) =>
              libraries?.resource(request.workspaceId, false)
                ? libraries.syncFingerprint(
                    target,
                    request.force,
                    runId,
                    signal,
                    reportProgress(target, signal, "sync"),
                  )
                : local.syncFingerprint
                  ? local.syncFingerprint(
                      target,
                      request.force,
                      runId,
                      signal,
                      reportProgress(target, signal, "sync"),
                    )
                  : Promise.resolve<FingerprintSyncOutcome>({ status: "unsupported" }),
            )
          : { status: "forbidden" as const };
        send({ type: "fingerprint_sync_result", requestId, ...target, outcome });
      }
    }
  }
}

export const PROBE_RPC_TIMEOUT_MS = 200_000;
export const SYNC_RPC_TIMEOUT_MS = 120_000;

async function requestTyped<T>(
  parse: (value: unknown) => T,
  request: () => Promise<unknown>,
  cancel: () => void,
  signal: AbortSignal,
): Promise<T | { status: "cancelled" | "timeout" | "offline" | "failed" }> {
  if (signal.aborted) return { status: "cancelled" };
  const stop = () => {
    try {
      cancel();
    } catch {
      // The execution device aborts its operation when its connection closes.
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    return parse(await request());
  } catch (error) {
    if (signal.aborted) return { status: "cancelled" };
    if (error instanceof DeviceUnavailable) {
      if (error.status === 504) {
        stop();
        return { status: "timeout" };
      }
      return { status: "offline" };
    }
    return { status: "failed" };
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export function requestProbe(
  request: () => Promise<unknown>,
  cancel: () => void,
  signal: AbortSignal,
): Promise<ProbeOutcome> {
  return requestTyped((value) => probeOutcome.parse(value), request, cancel, signal);
}

export function requestSync(
  request: () => Promise<unknown>,
  cancel: () => void,
  signal: AbortSignal,
): Promise<FingerprintSyncOutcome> {
  return requestTyped((value) => fingerprintSyncOutcome.parse(value), request, cancel, signal);
}

type RemoteProbeExtra = Pick<
  Extract<ReturnType<typeof probeNodeRequest.parse>, { type: "fingerprint_run" }>,
  "count" | "strict" | "backend" | "fast"
>;

export function probeRemoteSession(
  host: RemoteDevice,
  id: string,
  model: string,
  runId: string,
  signal: AbortSignal,
  extra?: RemoteProbeExtra,
  onProgress?: FingerprintProgressListener,
) {
  return followFingerprint(host, runId, signal, onProgress, () =>
    requestProbe(
      () =>
        host.request(
          "fingerprint_rpc",
          {
            type: "fingerprint_run",
            id,
            model,
            runId,
            ...(extra?.count !== undefined && { count: extra.count }),
            ...(extra?.strict !== undefined && { strict: extra.strict }),
            ...(extra?.backend !== undefined && { backend: extra.backend }),
            ...(extra?.fast !== undefined && { fast: extra.fast }),
          },
          PROBE_RPC_TIMEOUT_MS,
        ),
      () => cancelRemoteFingerprint(host, runId),
      signal,
    ),
  );
}

export function syncRemoteFingerprint(
  host: RemoteDevice,
  force: boolean | undefined,
  runId: string,
  signal: AbortSignal,
  id?: string,
  onProgress?: FingerprintProgressListener,
) {
  return followFingerprint(host, runId, signal, onProgress, () =>
    requestSync(
      () =>
        host.request(
          "fingerprint_rpc",
          {
            type: "fingerprint_sync",
            runId,
            ...(id !== undefined && { id }),
            ...(force !== undefined && { force }),
          },
          SYNC_RPC_TIMEOUT_MS,
        ),
      () => cancelRemoteFingerprint(host, runId),
      signal,
    ),
  );
}

function cancelRemoteFingerprint(host: RemoteDevice, runId: string) {
  const payload = { type: "fingerprint_cancel", runId };
  if (host.notify) host.notify("fingerprint_rpc", payload);
  else host.channel.notify("fingerprint_rpc", payload);
}

export async function followFingerprint<T>(
  host: RemoteDevice,
  runId: string,
  signal: AbortSignal,
  onProgress: FingerprintProgressListener | undefined,
  task: () => Promise<T>,
): Promise<T> {
  const stop =
    !signal.aborted && onProgress
      ? host.watchFingerprint?.(runId, (progress) => {
          if (!signal.aborted) onProgress(progress);
        })
      : undefined;
  if (stop) signal.addEventListener("abort", stop, { once: true });
  try {
    return await task();
  } finally {
    if (stop) {
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
}

export function parsePassive(value: unknown, target: FingerprintTarget): FingerprintUpdate | null {
  const update = fingerprintUpdate.nullable().parse(value);
  return update?.workspaceId === target.workspaceId && update.agentId === target.agentId
    ? update
    : null;
}
