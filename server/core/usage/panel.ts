import {
  fingerprintUpdate,
  probeOutcome,
  usageClientRequest,
  usageClientTypes,
  usageLibraryRequest,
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
  probe: (target: ProbeTarget, runId: string, signal: AbortSignal) => Promise<ProbeOutcome>;
};
type LibraryRequest = ReturnType<typeof usageLibraryRequest.parse>;

function modelAt(local: LocalAccess, target: FingerprintTarget) {
  return local.workspace(target.workspaceId)?.agents.get(target.agentId)?.info.model;
}

function passive(local: LocalAccess, target: FingerprintTarget): FingerprintUpdate | null {
  const model = modelAt(local, target);
  return model ? local.ledger().latest(target, model) : null;
}

export class ProbeRequests {
  private readonly running = new Map<string, AbortController>();

  cancel(id: string) {
    this.running.get(id)?.abort();
  }

  async run(
    id: string,
    lifetime: AbortSignal,
    probe: (signal: AbortSignal) => Promise<ProbeOutcome>,
  ): Promise<ProbeOutcome> {
    if (lifetime.aborted) return { status: "cancelled" };
    if (this.running.size) return { status: "busy" };
    const controller = new AbortController();
    this.running.set(id, controller);
    const scope = AbortSignal.any([controller.signal, lifetime]);
    try {
      const result = await probe(scope);
      return scope.aborted ? { status: "cancelled" } : result;
    } catch {
      return { status: scope.aborted ? "cancelled" : "failed" };
    } finally {
      this.running.delete(id);
    }
  }
}

export class LibraryUsage {
  private readonly requests = new ProbeRequests();
  constructor(
    private readonly local: LocalAccess,
    private readonly visible: () => ReadonlySet<string>,
  ) {}
  request(request: LibraryRequest, signal: AbortSignal) {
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
        return null;
      case "fingerprint_run":
        return this.requests.run(request.runId, signal, (scope) =>
          local.probe(request, request.runId, scope),
        );
    }
  }
}

export class UsagePanel {
  private readonly requests = new WeakMap<AbortSignal, ProbeRequests>();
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
      if (authorized()) reply(value);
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
        return;
      case "fingerprint_run": {
        const target = { workspaceId: request.workspaceId, agentId: request.agentId };
        const selected = { ...target, expectedModel: request.expectedModel };
        const runs = this.requests.get(lifetime) ?? new ProbeRequests();
        this.requests.set(lifetime, runs);
        const runId = crypto.randomUUID();
        const outcome = canSpend
          ? await runs.run(requestId, lifetime, (signal) =>
              libraries?.resource(request.workspaceId, false)
                ? libraries.probe(selected, runId, signal)
                : local.probe(selected, runId, signal),
            )
          : { status: "forbidden" as const };
        send({ type: "fingerprint_report", requestId, ...target, outcome });
      }
    }
  }
}

export async function requestProbe(
  request: () => Promise<unknown>,
  cancel: () => void,
  signal: AbortSignal,
): Promise<ProbeOutcome> {
  if (signal.aborted) return { status: "cancelled" };
  const stop = () => {
    try {
      cancel();
    } catch {
      // The execution device aborts its probe when its connection closes.
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    return probeOutcome.parse(await request());
  } catch {
    return { status: signal.aborted ? "cancelled" : "offline" };
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export function probeRemoteSession(
  host: RemoteDevice,
  id: string,
  model: string,
  runId: string,
  signal: AbortSignal,
) {
  return requestProbe(
    () => host.request("fingerprint_rpc", { type: "fingerprint_run", id, model, runId }),
    () => host.channel.notify("fingerprint_rpc", { type: "fingerprint_cancel", runId }),
    signal,
  );
}

export function parsePassive(value: unknown, target: FingerprintTarget): FingerprintUpdate | null {
  const update = fingerprintUpdate.nullable().parse(value);
  return update?.workspaceId === target.workspaceId && update.agentId === target.agentId
    ? update
    : null;
}
