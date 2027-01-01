import type { Host } from "yoke-wire/protocol/host";
import type {
  probeNodeRequest,
  FingerprintProgressListener,
  FingerprintSyncOutcome,
  ProbeOutcome,
} from "yoke-wire/protocol/usage";
import type { SessionConfig } from "yoke-wire/protocol/session";

type Request = ReturnType<typeof probeNodeRequest.parse>;

export class FingerprintExecution {
  private readonly probes = new Map<string, AbortController>();
  private readonly syncs = new Map<string, AbortController>();

  constructor(
    private readonly host: Host,
    private readonly session: (id: string) => SessionConfig | undefined,
    private readonly endpoint: (
      model: string,
    ) => import("yoke-wire/protocol/usage").ProbeEndpoint | undefined,
    private readonly environment: (
      model: string,
      backend: SessionConfig["backend"],
    ) => Record<string, string> | undefined,
  ) {}

  async handle(
    request: Request,
    lifetime: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome | FingerprintSyncOutcome | undefined> {
    const { runId } = request;
    if (request.type === "fingerprint_cancel") {
      this.probes.get(runId)?.abort();
      this.syncs.get(runId)?.abort();
      return;
    }
    if (lifetime.aborted) return { status: "cancelled" };
    const running = request.type === "fingerprint_run" ? this.probes : this.syncs;
    if (running.size) return { status: "busy" };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lifetime]);
    const report: FingerprintProgressListener | undefined =
      onProgress &&
      ((progress) => {
        if (!signal.aborted) onProgress(progress);
      });
    running.set(runId, controller);
    try {
      return request.type === "fingerprint_sync"
        ? ((await this.host.syncFingerprintData?.({ force: request.force }, signal, report)) ?? {
            status: "unsupported",
          })
        : await this.probe(request, signal, report);
    } finally {
      running.delete(runId);
    }
  }

  private async probe(
    request: Extract<Request, { type: "fingerprint_run" }>,
    signal: AbortSignal,
    onProgress?: FingerprintProgressListener,
  ): Promise<ProbeOutcome> {
    const { id, model, count, strict } = request;
    const config = this.session(id);
    if (config?.model && config.model !== model) return { status: "model-changed" };
    const endpoint = this.endpoint(model);
    const backend = config?.backend ?? request.backend;
    if (!this.host.probeModel || (!endpoint && !backend)) return { status: "unsupported" };
    return this.host.probeModel(
      {
        agentId: id,
        model,
        backend,
        fast: request.fast ?? config?.fast,
        providerEnv: config?.providerEnv ?? this.environment(model, backend),
        endpoint,
        count,
        strict,
      },
      signal,
      onProgress,
    );
  }
}
