import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  BaseTurnHandle,
  DubiasDetectorStore,
  createAvionics,
  probeHarnessModel,
  type Driver,
  type DriverCapabilities,
  type DubiasAnalysis,
  type DubiasDetector,
  type Session,
  type SessionSpec,
} from "../src";
import { turnTelemetry } from "../src/telemetry";
import { generateFixtureReply, writeDubiasFixtureDir } from "./helpers/dubias-fixture";

const caps: DriverCapabilities = {
  steer: "none",
  effort: ["low", "high"],
  fastMode: false,
  attachments: [],
  mcp: [],
  backgroundTasks: false,
  scheduledWake: false,
  autoUpdate: false,
};

function makeMockDriver(options: {
  id: string;
  reply: (callIndex: number, spec: SessionSpec) => string;
  observedModel?: string;
  expectedModel?: string | null;
  hold?: boolean;
  onOpen?: (spec: SessionSpec) => void;
}): {
  driver: Driver;
  openCount: () => number;
  closedCount: () => number;
  cwds: string[];
  sentPrompts: string[];
} {
  let openCount = 0;
  let closedCount = 0;
  const cwds: string[] = [];
  const sentPrompts: string[] = [];
  const driver: Driver = {
    id: options.id,
    capabilities: caps,
    probe: () => Promise.resolve({ id: options.id, available: true, capabilities: caps }),
    models: () => Promise.resolve([]),
    quota: () => Promise.resolve([]),
    commands: () => Promise.resolve([]),
    resume: () => {
      throw new Error("unexpected resume");
    },
    open(spec) {
      openCount++;
      const callIndex = openCount;
      cwds.push(spec.cwd);
      options.onOpen?.(spec);
      const listeners = new Set<(event: Parameters<Parameters<Session["on"]>[0]>[0]) => void>();
      let abortTurn: (() => void) | undefined;
      let turns = 0;
      const session: Session = {
        id: `probe-session-${callIndex}`,
        driver: options.id,
        capabilities: caps,
        send(input) {
          turns++;
          sentPrompts.push(input.text);
          const handle = new BaseTurnHandle(`t-${callIndex}-${turns}`);
          if (options.hold) {
            abortTurn = () => handle.emit({ kind: "result", content: "", interrupted: true });
            return handle;
          }
          const text = options.reply(callIndex, spec);
          queueMicrotask(() => {
            const telemetry = turnTelemetry(
              "codex",
              "app-server",
              spec.model,
              options.expectedModel === undefined ? (spec.model ?? null) : options.expectedModel,
              [
                {
                  model: options.observedModel ?? spec.model ?? null,
                  inputTokens: 120,
                  outputTokens: 310,
                  cacheReadTokens: 0,
                  cacheCreationTokens: 0,
                  reasoningTokens: 0,
                  completeness: "complete",
                },
              ],
              options.observedModel ? [options.observedModel] : [spec.model],
              "completed",
            );
            for (const listener of listeners) listener({ kind: "turn_telemetry", telemetry });
            handle.emit({ kind: "text_delta", content: text });
            handle.emit({ kind: "result", content: text });
          });
          return handle;
        },
        steer: () => Promise.resolve(false),
        interrupt: () => Promise.resolve(false),
        abort: () => {
          abortTurn?.();
          return Promise.resolve();
        },
        close: () => {
          closedCount++;
          abortTurn?.();
          return Promise.resolve();
        },
        configure: () => Promise.resolve({ applied: "next_turn" }),
        setMcpServers: () => Promise.resolve(),
        stopTask: () => Promise.resolve(),
        cancelWake: () => Promise.resolve(null),
        state: () => ({
          runState: "idle",
          isRunning: false,
          canSteer: false,
          interruptPending: false,
          effectiveEffort: null,
          context: null,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            turns,
            durationMs: 0,
          },
          backgroundTasks: [],
          wake: null,
        }),
        snapshot: () => ({
          driver: options.id,
          sessionId: `probe-session-${callIndex}`,
          spec: { driver: options.id, cwd: spec.cwd, model: spec.model },
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            turns,
            durationMs: 0,
          },
        }),
        on(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      return session;
    },
  };
  return {
    driver,
    openCount: () => openCount,
    closedCount: () => closedCount,
    cwds,
    sentPrompts,
  };
}

it("runs 3 isolated probeMode sessions per Dubias round, matches genuine models, and catches silent downgrades", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-hprobe-"));
  const dataDir = join(dir, "dubias-data");
  writeDubiasFixtureDir(dataDir, { builtAt: "2026-12-30T05:56:00.421Z" });
  const store = new DubiasDetectorStore({ cachePath: join(dir, "unused.bin"), sources: dataDir });
  const seenSpecs: SessionSpec[] = [];
  try {
    // 1. Genuine Astra matches across 3 separate isolated sessions and 3 separate temp cwds.
    const genuine = makeMockDriver({
      id: "codex",
      reply: (idx) => generateFixtureReply("gpt-6.2-astra", 10 + idx),
      onOpen: (spec) => seenSpecs.push(spec),
    });
    const app = createAvionics({
      drivers: [genuine.driver],
      fingerprintCachePath: join(dir, "unused.bin"),
      fingerprintDataUrls: dataDir,
    });
    try {
      const ok = await app.probeModel(
        { driver: "codex", model: "gpt-6.2-astra", effort: "high" },
        { signal: new AbortController().signal },
      );
      expect(ok.status).toBe("completed");
      if (ok.status !== "completed") throw new Error("expected report");
      expect(genuine.openCount()).toBe(3);
      expect(genuine.closedCount()).toBe(3);
      expect(new Set(genuine.cwds).size).toBe(3);
      for (const cwd of genuine.cwds) expect(existsSync(cwd)).toBe(false);
      for (const spec of seenSpecs) {
        expect(spec.probeMode).toBe(true);
        expect(spec.mcpServers).toEqual({});
        expect(spec.systemPrompt).toBeUndefined();
      }
      expect(ok.report.evidence.status).toBe("consistent");
      expect(ok.report.confidence).toBe("high");
      expect(ok.report.dubias?.claimVerdict).toBe("matched");
      expect(ok.report.dubias?.prediction).toBe("gpt-6.2-astra");
      expect(ok.report.dubias?.probability ?? 0).toBeGreaterThan(0.9);
      expect(ok.report.dubias?.usedOutputs).toBe(3);
      expect(ok.report.dubias?.bankModelCount).toBe(3);
    } finally {
      await app.dispose();
    }

    // 2. Silent downgrade: claiming Astra while responding with Luna distribution.
    const downgraded = makeMockDriver({
      id: "codex",
      reply: (idx) => generateFixtureReply("gpt-6-luna", 50 + idx),
      observedModel: "gpt-6.2-astra",
    });
    const caught = await probeHarnessModel({
      driver: downgraded.driver,
      driverId: "codex",
      model: "gpt-6.2-astra",
      effort: "high",
      store,
      signal: new AbortController().signal,
    });
    expect(caught.status).toBe("completed");
    if (caught.status !== "completed") throw new Error("expected report");
    expect(caught.report.evidence.status).toBe("mismatch");
    expect(caught.report.confidence).toBe("high");
    expect(caught.report.dubias?.claimVerdict).toBe("mismatched");
    expect(caught.report.dubias?.prediction).toBe("gpt-6-luna");
    expect(caught.report.dubias?.candidates[0]?.model).toBe("gpt-6-luna");
    expect(caught.report.dimensions).toContainEqual({
      dimension: "dubias-ranking",
      status: "mismatch",
    });

    // 3. Synthetic sorted sequence -> not_model -> mismatch / high.
    const sorted = makeMockDriver({
      id: "codex",
      reply: () => Array.from({ length: 300 }, (_, i) => i + 1).join(", "),
    });
    const notModel = await probeHarnessModel({
      driver: sorted.driver,
      driverId: "codex",
      model: "gpt-6.2-astra",
      store,
      signal: new AbortController().signal,
    });
    expect(notModel.status).toBe("completed");
    if (notModel.status !== "completed") throw new Error("expected report");
    expect(notModel.report.dubias?.decision).toBe("not_model");
    expect(notModel.report.dubias?.claimVerdict).toBe("not-model");
    expect(notModel.report.evidence.status).toBe("mismatch");
    expect(notModel.report.confidence).toBe("high");

    // 4. Partial replies (1/3 valid) -> partial ranking without false mismatch.
    const partialDriver = makeMockDriver({
      id: "codex",
      reply: (idx) => (idx === 1 ? generateFixtureReply("gpt-6.2-astra", 77) : "I cannot do that."),
    });
    const partial = await probeHarnessModel({
      driver: partialDriver.driver,
      driverId: "codex",
      model: "gpt-6.2-astra",
      store,
      signal: new AbortController().signal,
    });
    expect(partial.status).toBe("completed");
    if (partial.status !== "completed") throw new Error("expected report");
    expect(partial.report.dubias?.decision).toBe("partial");
    expect(partial.report.dubias?.claimVerdict).toBe("partial-match");
    expect(partial.report.dubias?.usedOutputs).toBe(1);
    expect(partial.report.confidence).toBe("low");

    // 5. Out-of-bank model (qoder/auto) returns ranked candidates without false mismatch.
    const autoDriver = makeMockDriver({
      id: "qoder",
      reply: (idx) => generateFixtureReply("claude-opus-5.5", 90 + idx),
      expectedModel: null,
    });
    const outOfBank = await probeHarnessModel({
      driver: autoDriver.driver,
      driverId: "qoder",
      model: "qoder/auto",
      store,
      signal: new AbortController().signal,
    });
    expect(outOfBank.status).toBe("completed");
    if (outOfBank.status !== "completed") throw new Error("expected report");
    expect(outOfBank.report.dubias?.claimVerdict).toBe("out-of-bank");
    expect(outOfBank.report.dubias?.prediction).toBe("claude-opus-5.5");
    expect(outOfBank.report.evidence.status).not.toBe("mismatch");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("flags replay responses, inline <think> markup, cancellation cleanup, timeout, and dispose()", async () => {
  const dir = await mkdtemp(join(tmpdir(), "avionics-hprobe-edge-"));
  const dataDir = join(dir, "dubias-data");
  writeDubiasFixtureDir(dataDir);
  const store = new DubiasDetectorStore({ cachePath: join(dir, "unused.bin"), sources: dataDir });
  try {
    // 1. Replay detection (stubbed Dubias analysis with replay payload).
    const replayDetector: DubiasDetector = {
      builtAt: "2026-12-30T00:00:00.000Z",
      modelCount: 3,
      analyze: (): DubiasAnalysis => ({
        decision: "scored",
        prediction: "gpt-6.2-astra",
        prediction_name: "gpt-6.2-astra",
        family_prediction: "gpt",
        family_prediction_name: "GPT",
        results: [
          {
            model: "gpt-6.2-astra",
            display_name: "gpt-6.2-astra",
            family: "gpt",
            family_name: "GPT",
            score: 1.5,
            probability: null,
          },
        ],
        ranking_score: 1.5,
        probability: null,
        probability_status: "unavailable",
        probability_scope: null,
        calibration: null,
        replay: {
          references: [
            {
              sample: 1,
              model: "gpt-6.2-astra",
              reply_length: 300,
              reference_length: 300,
              edits: 0,
            },
          ],
          pairs: [],
        },
        used_outputs: 3,
        diagnostics: [],
        sequence: { autocorrelation: -0.5, small_step_share: 0.01, model_like: true },
        method: "shared-detector-v2",
        model_version: { base_sha256: "abc" },
        evidence: {
          insufficient: true,
          label: "",
          reason: "",
          threshold: null,
          method: "exact-replay",
        },
      }),
    };
    const replayMock = makeMockDriver({
      id: "codex",
      reply: (idx) => generateFixtureReply("gpt-6.2-astra", idx),
    });
    const replayRes = await probeHarnessModel({
      driver: replayMock.driver,
      driverId: "codex",
      model: "gpt-6.2-astra",
      detector: replayDetector,
      signal: new AbortController().signal,
    });
    expect(replayRes.status).toBe("completed");
    if (replayRes.status !== "completed") throw new Error("expected report");
    expect(replayRes.report.dubias?.replayDetected).toBe(true);
    expect(replayRes.report.dubias?.claimVerdict).toBe("replay");
    expect(replayRes.report.evidence.status).toBe("inconclusive");
    expect(replayRes.report.evidence.status).not.toBe("consistent");
    expect(replayRes.report.dimensions).toContainEqual({
      dimension: "dubias-replay",
      status: "mismatch",
    });

    // 1b. Built-in driver alias route uses resolved sessionModel for expected & claim evaluation.
    const aliasDriver = makeMockDriver({
      id: "codex",
      reply: (idx) => generateFixtureReply("gpt-6.2-astra", 20 + idx),
      observedModel: "gpt-6.2-astra",
    });
    const aliasApp = createAvionics({
      drivers: [aliasDriver.driver],
      routes: { "astra-alias": { driver: "codex", model: "gpt-6.2-astra" } },
      fingerprintCachePath: join(dir, "unused.bin"),
      fingerprintDataUrls: dataDir,
    });
    try {
      const aliasRes = await aliasApp.probeModel(
        { model: "astra-alias" },
        { signal: new AbortController().signal },
      );
      expect(aliasRes.status).toBe("completed");
      if (aliasRes.status !== "completed") throw new Error("expected alias report");
      expect(aliasRes.report.dubias?.claimVerdict).toBe("matched");
      expect(aliasRes.report.evidence.anomalies ?? []).not.toContain("model-id-mismatch");
    } finally {
      await aliasApp.dispose();
    }

    // 2. Inline <think> markup triggers hard mismatch.
    const thinkMock = makeMockDriver({
      id: "claude",
      reply: (idx) => `<think>picking</think>\n${generateFixtureReply("claude-opus-5.5", idx)}`,
    });
    const thinkRes = await probeHarnessModel({
      driver: thinkMock.driver,
      driverId: "claude",
      model: "claude-opus-5-5",
      store,
      count: 1,
      signal: new AbortController().signal,
    });
    expect(thinkRes.status).toBe("completed");
    if (thinkRes.status !== "completed") throw new Error("expected report");
    expect(thinkRes.report.evidence.status).toBe("mismatch");
    expect(thinkRes.report.evidence.anomalies).toContain("inline-think-markup");
    expect(thinkRes.report.dimensions).toContainEqual({
      dimension: "think-markup",
      status: "mismatch",
    });

    // 3. Cancellation cleans up temp directory and closes session.
    const controller = new AbortController();
    const cancelMock = makeMockDriver({
      id: "codex",
      reply: () => "",
      hold: true,
      onOpen: () => queueMicrotask(() => controller.abort()),
    });
    const cancelled = await probeHarnessModel({
      driver: cancelMock.driver,
      driverId: "codex",
      model: "gpt-6.2-astra",
      store,
      signal: controller.signal,
    });
    expect(cancelled).toEqual({ status: "cancelled" });
    expect(cancelMock.closedCount()).toBe(cancelMock.openCount());
    for (const cwd of cancelMock.cwds) expect(existsSync(cwd)).toBe(false);

    // 4. Turn errorCode "timeout" maps to probe status "timeout".
    const timeoutDriver: Driver = {
      ...makeMockDriver({ id: "codex", reply: () => "" }).driver,
      open() {
        const listeners = new Set<(event: Parameters<Parameters<Session["on"]>[0]>[0]) => void>();
        return {
          id: "to",
          driver: "codex",
          capabilities: caps,
          send() {
            const handle = new BaseTurnHandle("t-to");
            queueMicrotask(() =>
              handle.emit({ kind: "error", code: "timeout", content: "stalled" }),
            );
            return handle;
          },
          steer: () => Promise.resolve(false),
          interrupt: () => Promise.resolve(false),
          abort: () => Promise.resolve(),
          close: () => Promise.resolve(),
          configure: () => Promise.resolve({ applied: "next_turn" }),
          setMcpServers: () => Promise.resolve(),
          stopTask: () => Promise.resolve(),
          cancelWake: () => Promise.resolve(null),
          state: () => ({
            runState: "idle",
            isRunning: false,
            canSteer: false,
            interruptPending: false,
            effectiveEffort: null,
            context: null,
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
              turns: 0,
              durationMs: 0,
            },
            backgroundTasks: [],
            wake: null,
          }),
          snapshot: () => ({
            driver: "codex",
            sessionId: "to",
            spec: { driver: "codex", cwd: dir },
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
              turns: 0,
              durationMs: 0,
            },
          }),
          on(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        };
      },
    };
    expect(
      await probeHarnessModel({
        driver: timeoutDriver,
        driverId: "codex",
        model: "gpt-6.2-astra",
        store,
        count: 1,
        signal: new AbortController().signal,
      }),
    ).toEqual({ status: "timeout" });

    // 5. app.probeModel does not forward approve handler and dispose() aborts in-flight probes.
    let sawApprove: boolean | undefined;
    let markOpened!: () => void;
    const opened = new Promise<void>((res) => {
      markOpened = res;
    });
    const held = makeMockDriver({ id: "codex", reply: () => "", hold: true });
    const appDriver: Driver = {
      ...held.driver,
      open(spec, launch) {
        sawApprove = launch?.approve !== undefined;
        markOpened();
        return held.driver.open(spec, launch);
      },
    };
    const app = createAvionics({
      drivers: [appDriver],
      fingerprintCachePath: join(dir, "unused.bin"),
      fingerprintDataUrls: dataDir,
      approve: () => Promise.resolve(null),
    });
    const probePromise = app.probeModel(
      { driver: "codex", model: "gpt-6.2-astra" },
      { signal: new AbortController().signal },
    );
    await opened;
    await app.dispose();
    expect(await probePromise).toEqual({ status: "cancelled" });
    expect(sawApprove).toBe(false);
    expect(held.closedCount()).toBe(held.openCount());
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
