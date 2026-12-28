import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { compileCron } from "agent-team-wire/protocol/cron";
import {
  gateResult,
  gateStatus,
  pluginDelivery,
  pluginTrigger,
  workerStatus,
  type PluginEvent,
  type PluginTrigger,
  type TriggerSource,
  type TriggerStatus,
} from "agent-team-wire/protocol/plugin";
import { materialize, runScript } from "./runner";
import { runReadonly } from "./readonly";
import { writeAtomic, type Snapshot } from "./snapshot";

const maxJobs = 4;
const maxQueue = 16;
const observations = z.enum(["up", "down"]);
const activity = z.strictObject({
  enabled: z.boolean().optional(),
  lastMinute: z.number().optional(),
  cooldownUntil: z.number().optional(),
  recoverAfter: z.number().optional(),
  testingAt: z.number().optional(),
  lastGate: gateStatus.optional(),
  lastWorker: workerStatus.optional(),
});
type Activity = z.infer<typeof activity>;
const deliveries = z
  .array(
    z.object({
      event: pluginDelivery,
      expires: z.number(),
    }),
  )
  .max(maxQueue);
const savedTriggers = z.strictObject({
  probes: z.record(z.string(), z.object({ hash: z.string(), status: observations })),
  activities: z.record(z.string(), activity),
  deliveries,
});
type EventDelivery = z.infer<typeof deliveries>[number];
type Status = z.infer<typeof observations>;
type SchedulerTrigger = { spec: PluginTrigger; cron?: ReturnType<typeof compileCron> };

export class TriggerEngine {
  private saved?: z.infer<typeof savedTriggers>;
  private snapshot?: Snapshot;
  private active: SchedulerTrigger[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private running = new Map<AbortController, string>();
  private delivering = false;
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly publish: (event: PluginEvent) => Promise<boolean>,
    private readonly envAllowlist?: () => readonly string[] | undefined,
  ) {
    this.file = join(dir, "triggers.json");
  }

  private load() {
    if (this.saved) return this.saved;
    let saved: z.infer<typeof savedTriggers>;
    try {
      saved = savedTriggers.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw Error("Cannot read saved trigger state");
      saved = { probes: {}, activities: {}, deliveries: [] };
    }
    for (const entry of Object.values(saved.activities)) {
      if (entry.recoverAfter === undefined) continue;
      entry.cooldownUntil = Math.max(entry.cooldownUntil ?? 0, entry.recoverAfter);
      entry.lastWorker = { at: Date.now(), outcome: "interrupted" };
      delete entry.recoverAfter;
    }
    this.saved = saved;
    return saved;
  }

  private save() {
    writeAtomic(this.file, JSON.stringify(this.load()));
  }

  activate(snapshot?: Snapshot) {
    clearInterval(this.timer);
    for (const job of this.running.keys()) job.abort();
    this.snapshot = snapshot;
    this.active = (snapshot?.plugin?.manifest.triggers ?? []).flatMap((input) => {
      const spec = pluginTrigger.safeParse(input).data;
      if (!spec) return [];
      return [{ spec, cron: spec.type === "cron" ? compileCron(spec.cron) : undefined }];
    });
    if (!this.active.length) return;
    this.timer = setInterval(() => this.tick(Date.now()), 5000);
    this.timer.unref();
  }

  close() {
    this.activate();
  }

  private record(id: string) {
    const entries = this.load().activities;
    if (!Object.hasOwn(entries, id))
      Object.defineProperty(entries, id, { value: {}, enumerable: true, configurable: true });
    return entries[id];
  }

  private enabled(spec: PluginTrigger, state: Activity) {
    return state.enabled ?? spec.enabled !== false;
  }

  private count(id: string) {
    return [...this.running.values()].filter((key) => key === id).length;
  }

  summary(): TriggerStatus[] {
    return this.active.map(({ spec }) => {
      const state = this.record(spec.id);
      return {
        id: spec.id,
        type: spec.type,
        label: spec.label,
        enabled: this.enabled(spec, state),
        target: spec.target ?? { kind: "lead" },
        running: this.count(spec.id),
        cooldownUntil: state.cooldownUntil,
        lastGate: state.lastGate,
        lastWorker: state.lastWorker,
      };
    });
  }

  async control(hash: string, id: string, operation: "enable" | "disable" | "test") {
    const spec = this.active.find(({ spec }) => spec.id === id)?.spec;
    if (!spec || this.snapshot?.hash !== hash) throw Error("Trigger is out of date");
    const entry = this.record(id);
    if (operation !== "test") {
      entry.enabled = operation === "enable";
      this.save();
      if (!entry.enabled) {
        for (const [job, trigger] of this.running) {
          if (trigger === id) job.abort();
        }
      }
      return;
    }
    const now = Date.now();
    if (now - (entry.testingAt ?? 0) < 1000) throw Error("Trigger tested too recently");
    const probes = this.load().probes;
    const probe =
      spec.type === "cron" || !Object.hasOwn(probes, spec.probe) ? undefined : probes[spec.probe];
    const source =
      spec.type === "cron"
        ? { type: "cron" as const, at: now }
        : probe && {
            type: spec.type,
            at: now,
            probe: spec.probe,
            status: probe.status,
            previous: "unknown" as const,
          };
    const job = this.start(spec, source, true);
    if (!job) throw Error("Trigger concurrency limit reached");
    await job;
  }

  observe(probe: string, status: Status, at: number, latencyMs: number) {
    if (!this.active.some(({ spec }) => spec.type !== "cron" && spec.probe === probe)) return;
    const hash = this.snapshot!.hash;
    const saved = this.load();
    const previous = Object.hasOwn(saved.probes, probe) ? saved.probes[probe] : undefined;
    if (previous?.hash === hash && previous.status === status) return;
    const before = previous?.hash === hash ? previous.status : "unknown";
    Object.defineProperty(saved.probes, probe, {
      value: { hash, status },
      enumerable: true,
      configurable: true,
    });
    this.save();
    for (const { spec } of this.active) {
      if (spec.type === "cron" || spec.probe !== probe) continue;
      if (
        (spec.type === "probe_down" && status === "down") ||
        (spec.type === "probe_change" && before !== "unknown")
      )
        void this.start(spec, { type: spec.type, at, probe, previous: before, status, latencyMs });
    }
  }

  private tick(at: number) {
    try {
      const date = new Date(at);
      const slot = Math.floor(at / 60_000);
      for (const { spec, cron } of this.active) {
        if (cron?.(date) && slot > (this.record(spec.id).lastMinute ?? -1))
          void this.start(spec, { type: "cron", at });
      }
      void this.drain();
    } catch {
      // A damaged or unwritable state file must keep automatic execution paused.
    }
  }

  private start(spec: PluginTrigger, source: TriggerSource | undefined, manual = false) {
    const snapshot = this.snapshot;
    if (
      !snapshot?.plugin ||
      this.count(spec.id) >= (spec.max_concurrency ?? 1) ||
      this.running.size >= maxJobs
    )
      return;
    const now = Date.now();
    const state = this.record(spec.id);
    if (!manual && source) {
      if (source.type === "cron") state.lastMinute = Math.floor(source.at / 60_000);
      if (
        !this.enabled(spec, state) ||
        now < (state.cooldownUntil ?? 0) ||
        this.load().deliveries.length >= maxQueue
      ) {
        if (source.type === "cron") this.save();
        return;
      }
      state.cooldownUntil = now + spec.cooldown_sec * 1000;
      state.recoverAfter = Math.max(
        state.recoverAfter ?? 0,
        now + (spec.gate.timeout_ms ?? 6000) + (spec.worker.timeout_ms ?? 6000) + 15_000,
      );
    } else {
      state.testingAt = now;
    }
    this.save();
    const job = new AbortController();
    this.running.set(job, spec.id);
    const event = {
      triggerId: spec.id,
      eventId: randomUUID(),
      hash: snapshot.hash,
      target: spec.target ?? { kind: "lead" as const },
    };
    const live = () => this.snapshot === snapshot && !job.signal.aborted;
    const run = async () => {
      if (!manual && !(await this.publish({ ...event, op: "permit" }))) return;
      if (!live()) return;
      const pkg = snapshot.plugin!;
      const input = {
        type: "trigger",
        triggerId: spec.id,
        dryRun: manual,
        source,
        config: pkg.manifest.config ?? {},
      };
      const allowlist = this.envAllowlist?.();
      let gate: z.infer<typeof gateResult>;
      try {
        gate = gateResult.parse(
          await runScript(materialize(this.dir, snapshot), spec.gate, pkg, input, false, {
            network: false,
            signal: job.signal,
            envAllowlist: allowlist,
          }),
        );
      } catch {
        if (live()) state.lastGate = { at: Date.now(), dryRun: manual, outcome: "error" };
        return;
      }
      if (!live()) return;
      state.lastGate = {
        at: Date.now(),
        dryRun: manual,
        outcome: gate.trigger ? "passed" : "skipped",
        summary: gate.trigger ? gate.summary : undefined,
      };
      this.save();
      if (manual || !gate.trigger) return;
      const result = await runReadonly(pkg, spec.worker, { ...input, gate }, job.signal, allowlist);
      if (!live()) return;
      const queue = this.load().deliveries;
      if (queue.length >= maxQueue) throw Error("Trigger delivery queue is full");
      queue.push({
        event: { ...event, op: "deliver", result },
        expires: Date.now() + 6 * 3600_000,
      });
      state.lastWorker = { at: Date.now(), outcome: "pending" };
      this.save();
      void this.drain();
    };
    return run()
      .catch(() => {
        if (live()) state.lastWorker = { at: Date.now(), outcome: "error" };
      })
      .finally(() => {
        this.running.delete(job);
        if (!this.count(spec.id)) delete state.recoverAfter;
        try {
          this.save();
        } catch {
          /* Execution stays locked if storage is unavailable. */
        }
      });
  }

  private async drain() {
    if (this.delivering) return;
    this.delivering = true;
    try {
      let pending: EventDelivery | undefined;
      const queue = this.load().deliveries;
      while ((pending = queue[0])) {
        const { event } = pending;
        const approved = event.hash === this.snapshot?.hash;
        const delivered = approved && pending.expires > Date.now() && (await this.publish(event));
        queue.shift();
        if (approved) {
          this.record(event.triggerId).lastWorker = {
            at: Date.now(),
            outcome: delivered ? "delivered" : "error",
          };
        }
        this.save();
      }
    } catch {
      // Unacknowledged deliveries retry without rerunning their gate or worker.
    } finally {
      this.delivering = false;
    }
  }
}
