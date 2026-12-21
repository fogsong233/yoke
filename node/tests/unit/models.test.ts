import { restrictDirectory } from "../../../server/local/platform/private-files";
import { EventEmitter } from "node:events";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ExecutionNode } from "../../../scripts/device-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  LEGACY_MODELS as harnessLegacyModels,
  MODEL_OPTIONS as harnessModels,
} from "avionics/models";
import {
  LEGACY_MODELS,
  MODEL_OPTIONS,
  backendForModel,
  codexContextWindow,
  codexFastTier,
  defaultEffortForModel,
  effortLevelsForModel,
  supportsAdaptiveThinking,
  supportsFastMode,
  type ModelOption,
} from "agent-team-wire/presets";
import {
  ModelDiscovery,
  mergeModels,
  parseAgyModels,
  parseCodexModelsCache,
  probeAgyModels,
  readCodexModels,
} from "../../src/models";
import { AgySession } from "../../src/session/agy";
import type { SessionResponse } from "../../src/session/acp";
import type { RpcMessage, Transport } from "../../src/session/codex-rpc";
import { LocalHost } from "../../src/session/host";
import { localProjects } from "../../../server/local/project/local";
import { Channel } from "agent-team-wire/protocol/channel";
import { modelOption } from "agent-team-wire/protocol/device";
import { HostRegistry } from "agent-team-wire/protocol/host";
import { RemoteHost } from "../../../server/core/remote";
import { Workspace } from "../../../server/core/workspace/workspace";
import { FakeSession } from "../../../server/tests/fakes";

class Wire extends EventEmitter {
  peer?: Wire;
  send(text: string) {
    queueMicrotask(() => this.peer?.emit("message", Buffer.from(text)));
  }
  terminate() {}
}

function wirePair() {
  const a = new Wire();
  const b = new Wire();
  a.peer = b;
  b.peer = a;
  return { a, b };
}

function fakeAcpTransport(opts: {
  sessionNew?: SessionResponse;
  onWrite?: (msg: RpcMessage) => void;
  onSetConfig?: (configId: string, value: string) => SessionResponse;
  hangSessionNew?: boolean;
}) {
  const listeners: Array<(m: RpcMessage) => void> = [];
  const closers: Array<(reason: string) => void> = [];
  const sent: RpcMessage[] = [];
  let closed = false;
  const emit = (msg: RpcMessage) => {
    if (closed) return;
    queueMicrotask(() => {
      if (closed) return;
      for (const cb of listeners) cb(msg);
    });
  };
  const transport: Transport = {
    write: (msg) => {
      sent.push(msg);
      opts.onWrite?.(msg);
      if (msg.method === "initialize" && msg.id !== undefined) {
        emit({ id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === "session/new" && msg.id !== undefined) {
        if (opts.hangSessionNew) return;
        emit({
          id: msg.id,
          result: opts.sessionNew ?? { sessionId: "probe-session", configOptions: [] },
        });
      } else if (msg.method === "session/set_config_option" && msg.id !== undefined) {
        const params = (msg.params ?? {}) as { configId?: string; value?: string };
        const result = opts.onSetConfig?.(params.configId ?? "", params.value ?? "") ?? {
          configOptions: [],
        };
        emit({ id: msg.id, result });
      } else if (msg.method === "session/prompt" && msg.id !== undefined) {
        emit({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    },
    onMessage: (cb) => listeners.push(cb),
    onClose: (cb) => closers.push(cb),
    close: () => {
      if (closed) return;
      closed = true;
      for (const cb of closers) cb("closed");
    },
  };
  return {
    transport,
    sent,
    isClosed: () => closed,
  };
}

const SAMPLE_AGY_RESPONSE: SessionResponse = {
  sessionId: "acp-sess-1",
  models: {
    currentModelId: "gemini-4-neon-high",
    availableModels: [
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
      { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
      { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
      { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
      { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
      { modelId: "gemini-5-pro-high", name: "Gemini 5 Pro (High)" },
      { modelId: "gemini-5-pro-xhigh", name: "Gemini 5 Pro (XHigh)" },
      { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
      { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
      { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      { modelId: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
      { modelId: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
      { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
    ],
  },
  configOptions: [
    {
      id: "model",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-5-pro", name: "Gemini 5 Pro" },
        { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    },
    {
      id: "thought_level",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
  ],
};

const tempDirs: string[] = [];
function makeLocalTempDir(prefix: string): string {
  const root = path.resolve(process.cwd(), ".tmp-dynamic-models-tests");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  AgySession.hooks = null;
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const root = path.resolve(process.cwd(), ".tmp-dynamic-models-tests");
  if (fs.existsSync(root) && fs.readdirSync(root).length === 0) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the wire model presets aligned with the public harness catalog", () => {
  expect(MODEL_OPTIONS).toEqual(harnessModels);
  expect(LEGACY_MODELS).toEqual(harnessLegacyModels);
});

describe("agy dynamic model discovery", () => {
  it("parses all agy models including Opus, Claude, Gemini, Orchestrator, and GPT without prefix collisions", () => {
    const parsed = parseAgyModels(SAMPLE_AGY_RESPONSE);
    expect(parsed).not.toBeNull();
    expect(parsed!.map((m) => m.id)).toEqual([
      "agy/gemini-4-neon",
      "agy/gemini-4-carbon",
      "agy/gemini-5-pro",
      "agy/gemini-pro-orchestrator-neon",
      "agy/gemini-pro-orchestrator",
      "agy/claude-opus-5-5",
      "agy/claude-sonnet-5-5",
      "agy/gpt-oss-120b-medium",
    ]);
    expect(parsed!.every((m) => m.backend === "agy")).toBe(true);

    const opus = parsed!.find((m) => m.id === "agy/claude-opus-5-5");
    expect(opus).toEqual({
      id: "agy/claude-opus-5-5",
      label: "Claude Opus 5.5",
      backend: "agy",
      effortLevels: ["low", "medium", "high"],
      defaultEffort: "high",
    });

    const gemini5 = parsed!.find((m) => m.id === "agy/gemini-5-pro");
    expect(gemini5).toEqual({
      id: "agy/gemini-5-pro",
      label: "Gemini 5 Pro",
      backend: "agy",
      effortLevels: ["high", "xhigh"],
      defaultEffort: "high",
    });

    // Orchestrator base id must not treat "-neon" from its sibling model as a thought level.
    expect(parsed!.find((m) => m.id === "agy/gemini-pro-orchestrator")?.effortLevels).toEqual([]);
    expect(parsed!.find((m) => m.id === "agy/gemini-pro-orchestrator-neon")?.effortLevels).toEqual(
      [],
    );
    // gpt-oss-120b-medium is a literal model id, not a "-medium" thought-level suffix.
    expect(parsed!.find((m) => m.id === "agy/gpt-oss-120b-medium")?.effortLevels).toEqual([]);
  });

  it("falls back to parsing models.availableModels when configOptions is absent", () => {
    const parsed = parseAgyModels({
      sessionId: "s",
      models: {
        currentModelId: "claude-opus-5-5-medium",
        availableModels: [
          { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
          { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
          { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
        ],
      },
    });
    expect(parsed).toEqual([
      {
        id: "agy/claude-opus-5-5",
        label: "Claude Opus 5.5",
        backend: "agy",
        effortLevels: ["low", "medium", "high"],
        defaultEffort: "medium",
      },
    ]);
  });

  it("probes via initialize + session/new only, closes transport, and removes temp dir", async () => {
    const tempRoot = makeLocalTempDir("probe-root-");
    let capturedCwd = "";
    const fake = fakeAcpTransport({ sessionNew: SAMPLE_AGY_RESPONSE });

    const models = await probeAgyModels({
      tempRoot,
      transport: (cwd) => {
        capturedCwd = cwd;
        expect(fs.existsSync(cwd)).toBe(true);
        return fake.transport;
      },
    });

    expect(models?.some((m) => m.id === "agy/claude-opus-5-5")).toBe(true);
    expect(models?.some((m) => m.id === "agy/gemini-5-pro")).toBe(true);
    expect(fake.sent.map((m) => m.method)).toEqual(["initialize", "session/new"]);
    expect(fake.sent.some((m) => m.method === "session/prompt")).toBe(false);
    expect(fake.isClosed()).toBe(true);
    expect(capturedCwd).not.toBe("");
    expect(fs.existsSync(capturedCwd)).toBe(false);
  });

  it("returns null and closes transport cleanly on timeout", async () => {
    const fake = fakeAcpTransport({ hangSessionNew: true });
    const models = await probeAgyModels({
      cwd: makeLocalTempDir("timeout-"),
      timeoutMs: 30,
      transport: () => fake.transport,
    });
    expect(models).toBeNull();
    expect(fake.isClosed()).toBe(true);
  });

  it("does not emit unhandledRejection when transport closes asynchronously after timeout", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const listeners: Array<(m: RpcMessage) => void> = [];
      const closers: Array<(reason: string) => void> = [];
      let closeCalled = false;
      const transport: Transport = {
        write: (msg) => {
          if (msg.method === "initialize" && msg.id !== undefined) {
            queueMicrotask(() => {
              for (const cb of listeners) cb({ id: msg.id, result: { protocolVersion: 1 } });
            });
          }
          // Hang session/new until after timeout.
        },
        onMessage: (cb) => listeners.push(cb),
        onClose: (cb) => closers.push(cb),
        close: () => {
          if (closeCalled) return;
          closeCalled = true;
          // Mirror real spawnAgy: SIGTERM exits asynchronously after close() returns.
          setTimeout(() => {
            for (const cb of closers) cb("agy acp exited (SIGTERM)");
          }, 15);
        },
      };

      const models = await probeAgyModels({
        cwd: makeLocalTempDir("async-timeout-"),
        timeoutMs: 20,
        transport: () => transport,
      });
      expect(models).toBeNull();
      expect(closeCalled).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("retries temp dir cleanup on transport close after an initial EBUSY rmSync failure", async () => {
    const tempRoot = makeLocalTempDir("ebusy-root-");
    let capturedCwd = "";
    const listeners: Array<(m: RpcMessage) => void> = [];
    const closers: Array<(reason: string) => void> = [];
    let closed = false;
    const transport: Transport = {
      write: (msg) => {
        if (msg.method === "initialize" && msg.id !== undefined) {
          queueMicrotask(() => {
            for (const cb of listeners) cb({ id: msg.id, result: { protocolVersion: 1 } });
          });
        } else if (msg.method === "session/new" && msg.id !== undefined) {
          queueMicrotask(() => {
            for (const cb of listeners) cb({ id: msg.id, result: SAMPLE_AGY_RESPONSE });
          });
        }
      },
      onMessage: (cb) => listeners.push(cb),
      onClose: (cb) => closers.push(cb),
      close: () => {
        if (closed) return;
        closed = true;
        // Fire onClose asynchronously after finally's cleanupDir() hits EBUSY.
        setTimeout(() => {
          for (const cb of closers) cb("exited");
        }, 20);
      },
    };

    let attempts = 0;
    const models = await probeAgyModels({
      tempRoot,
      rmDir: (dir) => {
        attempts++;
        if (attempts === 1) {
          const err = new Error("EBUSY: resource busy or locked") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
        fs.rmSync(dir, { recursive: true, force: true });
      },
      transport: (cwd) => {
        capturedCwd = cwd;
        return transport;
      },
    });
    expect(models?.length).toBeGreaterThan(0);
    expect(capturedCwd).not.toBe("");
    // First attempt failed with EBUSY in finally; once onClose fires (20ms), cleanupDir retries and removes it.
    await new Promise((r) => setTimeout(r, 50));
    expect(attempts).toBe(2);
    expect(fs.existsSync(capturedCwd)).toBe(false);
  });
});

describe("codex models_cache.json discovery", () => {
  it("parses visible models, sorts by priority, creates 1M variants, and ignores hidden entries", () => {
    const raw = JSON.stringify({
      client_version: "0.180.0",
      models: [
        {
          slug: "gpt-hidden",
          display_name: "GPT Hidden",
          visibility: "hide",
          priority: 0,
          default_reasoning_level: "high",
          supported_reasoning_levels: [{ effort: "high" }],
          context_window: 272000,
        },
        {
          slug: "gpt-6.5-nova",
          display_name: "GPT-6.5 Nova",
          visibility: "list",
          priority: 1,
          default_reasoning_level: "high",
          supported_reasoning_levels: [
            { effort: "low", description: "fast" },
            { effort: "medium", description: "balanced" },
            { effort: "high", description: "deep" },
            { effort: "xhigh", description: "extra" },
            { effort: "persistent", description: "long" },
          ],
          context_window: 500000,
          max_context_window: 1000000,
          service_tiers: [{ id: "priority", name: "Fast" }],
        },
        {
          slug: "gpt-6.3-astra",
          display_name: "GPT-6.3-Astra",
          visibility: "list",
          priority: 2,
          default_reasoning_level: "medium",
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
          context_window: 272000,
          additional_speed_tiers: ["fast"],
        },
      ],
    });

    const parsed = parseCodexModelsCache(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.clientVersion).toBe("0.180.0");
    expect(parsed!.models.map((m) => m.id)).toEqual([
      "gpt-6.5-nova",
      "gpt-6.5-nova[1m]",
      "gpt-6.3-astra",
    ]);
    expect(parsed!.models[0]).toEqual({
      id: "gpt-6.5-nova",
      label: "GPT-6.5 Nova",
      backend: "codex",
      effortLevels: ["low", "medium", "high", "xhigh", "persistent"],
      defaultEffort: "high",
      contextWindow: 500000,
      fastTier: "priority",
    });
    expect(parsed!.models[1]).toEqual({
      id: "gpt-6.5-nova[1m]",
      label: "GPT-6.5 Nova (1M)",
      backend: "codex",
      effortLevels: ["low", "medium", "high", "xhigh", "persistent"],
      defaultEffort: "high",
      contextWindow: 1000000,
      fastTier: "priority",
    });
    expect(parsed!.models[2].fastTier).toBe("priority");
  });

  it("reads from a local fixture directory and returns null on missing or invalid files", () => {
    const dir = makeLocalTempDir("codex-home-");
    expect(readCodexModels(dir)).toBeNull();

    fs.writeFileSync(path.join(dir, "models_cache.json"), "{broken json");
    expect(readCodexModels(dir)).toBeNull();

    fs.writeFileSync(
      path.join(dir, "models_cache.json"),
      JSON.stringify({
        client_version: "0.181.0",
        models: [
          {
            slug: "gpt-6.6-zenith",
            display_name: "GPT-6.6 Zenith",
            visibility: "list",
            default_reasoning_level: "medium",
            supported_reasoning_levels: [
              { effort: "low" },
              { effort: "medium" },
              { effort: "high" },
            ],
            context_window: 272000,
          },
        ],
      }),
    );
    const read = readCodexModels(dir);
    expect(read?.models.map((m) => m.id)).toEqual(["gpt-6.6-zenith"]);
    expect(read?.signature).toBeTruthy();
  });

  it("rejects oversized models_cache.json files and directories before reading", () => {
    const dir = makeLocalTempDir("codex-oversized-");
    const cacheFile = path.join(dir, "models_cache.json");

    // Directory at models_cache.json path -> null.
    fs.mkdirSync(cacheFile);
    expect(readCodexModels(dir)).toBeNull();
    fs.rmSync(cacheFile, { recursive: true, force: true });

    // Oversized valid JSON file (> 4 MiB) -> rejected before reading (otherwise gpt-huge would parse).
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        models: [
          {
            slug: "gpt-huge",
            display_name: "GPT Huge",
            visibility: "list",
            description: "x".repeat(4 * 1024 * 1024 + 64),
          },
        ],
      }),
    );
    expect(readCodexModels(dir)).toBeNull();
  });

  it("enforces protocol size and field limits across codex, agy, and mergeModels outputs", () => {
    const overlongSlug = "gpt-" + "x".repeat(250);
    const overlongLabel = "GPT " + "L".repeat(260);
    const manyEfforts = Array.from({ length: 40 }, (_, i) => ({ effort: `lvl${i}` }));
    manyEfforts.push({ effort: "e".repeat(80) });
    const manyModels = Array.from({ length: 520 }, (_, i) => ({
      slug: `gpt-bulk-${i}`,
      display_name: `GPT Bulk ${i}`,
      visibility: "list",
      supported_reasoning_levels: [{ effort: "medium" }],
      default_reasoning_level: "medium",
      context_window: 272000,
    }));

    const parsedCodex = parseCodexModelsCache(
      JSON.stringify({
        models: [
          {
            slug: overlongSlug,
            display_name: "Bad Slug",
            visibility: "list",
          },
          {
            slug: "gpt-bounded",
            display_name: overlongLabel,
            visibility: "list",
            default_reasoning_level: "lvl0",
            supported_reasoning_levels: manyEfforts,
            context_window: 272000,
            service_tiers: [{ id: "t".repeat(80), name: "Fast" }],
          },
          ...manyModels,
        ],
      }),
    );

    expect(parsedCodex).not.toBeNull();
    expect(parsedCodex!.models.some((m) => m.id === overlongSlug)).toBe(false);
    expect(parsedCodex!.models.length).toBeLessThanOrEqual(500);
    const bounded = parsedCodex!.models.find((m) => m.id === "gpt-bounded")!;
    expect(bounded.label.length).toBeLessThanOrEqual(200);
    expect(bounded.effortLevels!.length).toBe(32);
    expect(bounded.effortLevels!.every((e) => e.length <= 64)).toBe(true);
    expect(bounded.fastTier).toBeUndefined();

    const parsedAgy = parseAgyModels({
      sessionId: "s",
      configOptions: [
        {
          id: "model",
          currentValue: "claude-opus-5-5",
          options: [
            { value: "m".repeat(210), name: "Too Long" },
            { value: "claude-opus-5-5", name: "Opus " + "X".repeat(250) },
          ],
        },
        {
          id: "thought_level",
          currentValue: "high",
          options: [{ value: "high" }, { value: "z".repeat(80) }],
        },
      ],
    });
    expect(parsedAgy).not.toBeNull();
    expect(parsedAgy!.map((m) => m.id)).toEqual(["agy/claude-opus-5-5"]);
    expect(parsedAgy![0].label.length).toBeLessThanOrEqual(200);
    expect(parsedAgy![0].effortLevels).toEqual(["high"]);

    const merged = mergeModels(MODEL_OPTIONS, {
      agy: parsedAgy,
      codex: parsedCodex!.models,
    });
    expect(merged.length).toBeLessThanOrEqual(500);
    expect(z.array(modelOption).max(500).safeParse(merged).success).toBe(true);
    // Ensure agy models survive alongside large codex lists.
    expect(merged.some((m) => m.id === "agy/claude-opus-5-5")).toBe(true);
  });
});

describe("mergeModels and ModelDiscovery lifecycle", () => {
  it("merges discovered agy and codex models with static baseline, deduplicating by id", () => {
    const agyDiscovered = parseAgyModels(SAMPLE_AGY_RESPONSE)!;
    const codexDiscovered: ModelOption[] = [
      {
        id: "gpt-6.5-nova",
        label: "GPT-6.5 Nova",
        backend: "codex",
        effortLevels: ["low", "medium", "high", "ultra"],
        defaultEffort: "high",
        contextWindow: 500_000,
        fastTier: "priority",
      },
      {
        id: "gpt-6.3-astra",
        label: "GPT-6.3-Astra",
        backend: "codex",
        effortLevels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent", "omega"],
        defaultEffort: "high",
        contextWindow: 272_000,
        fastTier: "priority",
      },
    ];

    const merged = mergeModels(MODEL_OPTIONS, { agy: agyDiscovered, codex: codexDiscovered });
    const ids = merged.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);

    expect(ids).toContain("agy/claude-opus-5-5");
    expect(ids).toContain("agy/gemini-5-pro");
    expect(ids).toContain("gpt-6.5-nova");

    // Existing model gets updated effortLevels and defaultEffort while keeping nice static label.
    const astra = merged.find((m) => m.id === "gpt-6.3-astra")!;
    expect(astra.label).toBe("GPT-6.3 Astra");
    expect(astra.effortLevels).toContain("omega");
    expect(astra.defaultEffort).toBe("high");

    // Existing agy preset preserves its fresh-agent `effort` when still supported.
    const carbon = merged.find((m) => m.id === "agy/gemini-4-carbon")!;
    expect(carbon.effort).toBe("high");

    // Static-only backends (claude, cursor, qoder) remain intact.
    expect(merged.some((m) => m.id === "claude-opus-5-5" && m.backend === "claude")).toBe(true);
    expect(merged.some((m) => m.id === "cursor/grok-4.7" && m.backend === "cursor")).toBe(true);
  });

  it("falls back cleanly to static MODEL_OPTIONS when probes fail and keeps LEGACY_MODELS working", () => {
    const fallback = mergeModels(MODEL_OPTIONS, { agy: null, codex: null });
    expect(fallback.map((m) => m.id)).toEqual(MODEL_OPTIONS.map((m) => m.id));
    expect(LEGACY_MODELS.some((m) => m.id === "agy/gemini-4-argon")).toBe(true);
    expect(effortLevelsForModel("agy/gemini-4-argon", fallback)).toEqual(["low", "medium", "high"]);
  });

  it("auto-probes on startup, detects codex mtime and agy version changes, and supports manual refresh", async () => {
    const codexDir = makeLocalTempDir("watch-codex-");
    const cacheFile = path.join(codexDir, "models_cache.json");
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        models: [
          {
            slug: "gpt-7-alpha",
            display_name: "GPT-7 Alpha",
            visibility: "list",
            default_reasoning_level: "medium",
            supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }],
            context_window: 272000,
          },
        ],
      }),
    );

    let agyVersion = "1.6.0";
    let agyCalls = 0;
    const onChange = vi.fn();

    const discovery = new ModelDiscovery({
      codexHome: codexDir,
      autoStart: false,
      agyVersionIntervalMs: 0,
      statAgy: () => "fake-bin:100:100",
      readAgyVersion: () => Promise.resolve(agyVersion),
      probeAgy: () => {
        agyCalls++;
        if (agyCalls === 1) {
          return Promise.resolve([
            {
              id: "agy/claude-opus-5-5",
              label: "Claude Opus 5.5",
              backend: "agy",
              effortLevels: ["low", "medium", "high"],
              defaultEffort: "high",
            },
          ]);
        }
        return Promise.resolve([
          {
            id: "agy/claude-opus-5-5",
            label: "Claude Opus 5.5",
            backend: "agy",
            effortLevels: ["low", "medium", "high", "xhigh"],
            defaultEffort: "high",
          },
          {
            id: "agy/gemini-5-pro",
            label: "Gemini 5 Pro",
            backend: "agy",
            effortLevels: ["high", "xhigh"],
            defaultEffort: "high",
          },
        ]);
      },
      onChange,
    });

    // Initial manual/startup refresh.
    await discovery.refresh();
    expect(discovery.models.some((m) => m.id === "gpt-7-alpha")).toBe(true);
    expect(discovery.models.some((m) => m.id === "agy/claude-opus-5-5")).toBe(true);
    expect(onChange).toHaveBeenCalled();

    // No change -> checkForUpdates does not re-probe agy.
    expect(await discovery.checkForUpdates()).toBe(false);
    expect(agyCalls).toBe(1);

    // Update models_cache.json mtime + content -> auto-refreshes Codex without touching agy.
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        models: [
          {
            slug: "gpt-7-beta",
            display_name: "GPT-7 Beta",
            visibility: "list",
            default_reasoning_level: "high",
            supported_reasoning_levels: [{ effort: "high" }, { effort: "xhigh" }],
            context_window: 500000,
          },
        ],
      }),
    );
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(cacheFile, future, future);

    expect(await discovery.checkForUpdates()).toBe(true);
    expect(discovery.models.some((m) => m.id === "gpt-7-beta")).toBe(true);
    expect(agyCalls).toBe(1);

    // Bump agy CLI version -> auto-refreshes agy models.
    agyVersion = "1.7.0";
    expect(await discovery.checkForUpdates()).toBe(true);
    expect(agyCalls).toBe(2);
    expect(discovery.models.some((m) => m.id === "agy/gemini-5-pro")).toBe(true);

    discovery.close();
  });
});

describe("dynamic model routing and AgySession/Workspace/RemoteHost integration", () => {
  it("routes agy/claude-opus-5-5 to agy backend (never claude) and resolves dynamic metadata", () => {
    const catalog = mergeModels(MODEL_OPTIONS, {
      agy: parseAgyModels(SAMPLE_AGY_RESPONSE),
      codex: [
        {
          id: "gpt-6.5-nova[1m]",
          label: "GPT-6.5 Nova (1M)",
          backend: "codex",
          effortLevels: ["low", "medium", "high", "ultra"],
          defaultEffort: "high",
          contextWindow: 1_000_000,
          fastTier: "priority",
        },
      ],
    });

    expect(backendForModel("agy/claude-opus-5-5", catalog)).toBe("agy");
    expect(backendForModel("agy/claude-opus-6-future")).toBe("agy");
    expect(defaultEffortForModel("agy/claude-opus-5-5", catalog)).toBe("high");
    expect(effortLevelsForModel("agy/claude-opus-5-5", catalog)).toEqual(["low", "medium", "high"]);
    expect(supportsFastMode("agy/claude-opus-5-5", catalog)).toBe(false);
    expect(supportsAdaptiveThinking("agy/claude-opus-5-5", catalog)).toBe(false);

    expect(backendForModel("gpt-6.5-nova[1m]", catalog)).toBe("codex");
    expect(codexContextWindow("gpt-6.5-nova[1m]", catalog)).toBe(1_000_000);
    expect(codexFastTier("gpt-6.5-nova[1m]", catalog)).toBe("priority");
    expect(supportsFastMode("gpt-6.5-nova[1m]", catalog)).toBe(true);
  });

  it("sends model and thought_level config options in AgySession for dynamically discovered agy/claude-opus-5-5", async () => {
    const catalog = mergeModels(MODEL_OPTIONS, { agy: parseAgyModels(SAMPLE_AGY_RESPONSE) });
    const setCalls: Array<{ configId: string; value: string }> = [];
    const fake = fakeAcpTransport({
      sessionNew: SAMPLE_AGY_RESPONSE,
      onSetConfig: (configId, value) => {
        setCalls.push({ configId, value });
        if (configId === "model" && value === "claude-opus-5-5") {
          return {
            configOptions: [
              { id: "model", currentValue: "claude-opus-5-5" },
              {
                id: "thought_level",
                currentValue: "high",
                options: [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                ],
              },
            ],
          };
        }
        return {
          configOptions: [
            { id: "model", currentValue: "claude-opus-5-5" },
            {
              id: "thought_level",
              currentValue: value,
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
          ],
        };
      },
    });
    AgySession.hooks = {
      transport: () => fake.transport,
      mcpServer: () => ({ name: "panel", command: "noop", args: [], env: [] }),
      timers: false,
    };

    const session = new AgySession(
      {
        cwd: makeLocalTempDir("agy-sess-"),
        backend: "agy",
        model: "agy/claude-opus-5-5",
        effort: "medium",
      },
      () => catalog,
    );
    await session.send("hello");

    expect(setCalls).toEqual([
      { configId: "model", value: "claude-opus-5-5" },
      { configId: "thought_level", value: "medium" },
    ]);
    session.abort();
  });

  it("switches an agy agent to dynamic agy/claude-opus-5-5 via /model and rejects cross-backend move from claude", async () => {
    const catalog = mergeModels(MODEL_OPTIONS, { agy: parseAgyModels(SAMPLE_AGY_RESPONSE) });
    const registry = new HostRegistry();
    const sessions = new Map<string, FakeSession>();
    registry.register({
      id: "dev-1",
      label: "Dev 1",
      type: "local",
      connected: true,
      getInfo: () => ({
        id: "dev-1",
        label: "Dev 1",
        type: "local",
        connected: true,
        models: catalog,
      }),
      createSession: (id, config) => {
        const s = new FakeSession(config);
        sessions.set(id, s);
        return s;
      },
      restoreSession: (id, state) => {
        const s = new FakeSession(state.config);
        sessions.set(id, s);
        return s;
      },
      destroySession: (id) => {
        sessions.delete(id);
      },
    });

    const messages: string[] = [];
    const ws = new Workspace("ws-1", "Test", "proj", "dev-1", "/tmp/proj", registry, {
      onNewMessage: (_wsId, msg) => messages.push(msg.content),
      onStreamEvent: () => {},
      onMessageDone: () => {},
    });

    const agyAgent = ws.addAgent("Agy", "agy/gemini-4-carbon", "✦", "#8ab4f8", {
      backend: "agy",
      effort: "high",
    });
    const claudeAgent = ws.addAgent("Claude", "claude-opus-5-5", "⬡", "#9aa0a6", {
      backend: "claude",
      effort: "xhigh",
    });

    await ws.sendMessage("/model agy/claude-opus-5-5", agyAgent.id);
    const updatedAgy = ws.agentInfo(ws.agents.get(agyAgent.id)!);
    expect(updatedAgy.model).toBe("agy/claude-opus-5-5");
    expect(updatedAgy.effortLevels).toEqual(["low", "medium", "high"]);
    expect(updatedAgy.effort).toBe("high");
    expect(messages.at(-1)).toContain("Claude Opus 5.5");
    expect(messages.at(-1)).not.toContain("not in the model list");

    await ws.sendMessage("/model agy/claude-opus-5-5", claudeAgent.id);
    expect(ws.agents.get(claudeAgent.id)!.info.model).toBe("claude-opus-5-5");
    expect(messages.at(-1)).toContain("continues only on a Claude model");
  });

  it("exposes dynamic models on LocalHost and RemoteHost, handles refresh_models, and keeps fallback for older nodes", async () => {
    const initial: ModelOption[] = [
      ...MODEL_OPTIONS,
      {
        id: "agy/claude-opus-5-5",
        label: "Claude Opus 5.5",
        backend: "agy",
        effortLevels: ["low", "medium", "high"],
        defaultEffort: "high",
      },
    ];
    const refreshed: ModelOption[] = [
      ...initial,
      {
        id: "agy/gemini-5-pro",
        label: "Gemini 5 Pro",
        backend: "agy",
        effortLevels: ["high", "xhigh"],
        defaultEffort: "high",
      },
    ];

    const local = new LocalHost(
      restrictDirectory,
      "local",
      "Local",
      undefined,
      undefined,
      () => initial,
    );
    expect(local.getInfo().models?.some((m) => m.id === "agy/claude-opus-5-5")).toBe(true);

    // RemoteHost with dynamic models and refresh_models over Channel.
    const changed = vi.fn();
    const remote = new RemoteHost("dev-a", "Dev A", undefined, changed);
    const { a, b } = wirePair();
    let currentModels = initial;
    const nodeChannel = new Channel(
      (method) => {
        if (method === "refresh_models") {
          currentModels = refreshed;
          nodeChannel.notify(
            "settings",
            {
              accounts: [],
              defaultAccount: null,
              projects: {},
              quota: [],
              models: currentModels,
            },
            { replay: false },
          );
          return { models: currentModels };
        }
        throw Error("unexpected method: " + method);
      },
      (online) => {
        if (online) {
          nodeChannel.notify(
            "settings",
            {
              accounts: [],
              defaultAccount: null,
              projects: {},
              quota: [],
              models: currentModels,
            },
            { replay: false },
          );
        }
      },
    );
    remote.channel.attach(a);
    nodeChannel.attach(b);
    await new Promise((r) => setTimeout(r, 20));

    expect(remote.connected).toBe(true);
    expect(remote.getInfo().models?.some((m) => m.id === "agy/claude-opus-5-5")).toBe(true);
    expect(remote.getInfo().models?.some((m) => m.id === "agy/gemini-5-pro")).toBe(false);

    await remote.request("refresh_models", {});
    await new Promise((r) => setTimeout(r, 20));
    expect(remote.getInfo().models?.some((m) => m.id === "agy/gemini-5-pro")).toBe(true);

    // Legacy remote node omitting models -> RemoteHost exposes models: undefined cleanly.
    const legacy = new RemoteHost("legacy", "Legacy", undefined, () => {});
    const lp = wirePair();
    const legacyNode = new Channel(
      () => undefined,
      (online) => {
        if (online) {
          legacyNode.notify(
            "settings",
            { accounts: [], defaultAccount: null, projects: {}, quota: [] },
            { replay: false },
          );
        }
      },
    );
    legacy.channel.attach(lp.a);
    legacyNode.attach(lp.b);
    await new Promise((r) => setTimeout(r, 20));

    expect(legacy.connected).toBe(true);
    expect(legacy.getInfo().models).toBeUndefined();

    remote.channel.close();
    nodeChannel.close();
    legacy.channel.close();
    legacyNode.close();
  });

  it("throttles repeated manual refresh() calls during cooldown and allows force/post-cooldown refresh", async () => {
    let now = 10_000;
    let probeCalls = 0;
    const discovery = new ModelDiscovery({
      autoStart: false,
      refreshCooldownMs: 5_000,
      now: () => now,
      probeAgy: () => {
        probeCalls++;
        return Promise.resolve([
          {
            id: "agy/claude-opus-5-5",
            label: "Claude Opus 5.5",
            backend: "agy",
            effortLevels: ["low", "medium", "high"],
            defaultEffort: "high",
          },
        ]);
      },
    });

    await discovery.refresh();
    expect(probeCalls).toBe(1);

    // Within cooldown -> skipped.
    now += 2_000;
    await discovery.refresh();
    expect(probeCalls).toBe(1);

    // Force bypasses cooldown.
    await discovery.refresh({ force: true });
    expect(probeCalls).toBe(2);

    // Past cooldown -> probes again.
    now += 5_000;
    await discovery.refresh();
    expect(probeCalls).toBe(3);

    discovery.close();
  });

  it("allows ProjectManager.create() with dynamically discovered models for a device", () => {
    const base = makeLocalTempDir("pm-dynamic-");
    const repoRoot = path.join(base, "repo");
    fs.mkdirSync(repoRoot, { recursive: true });
    const catalog = mergeModels(MODEL_OPTIONS, { agy: parseAgyModels(SAMPLE_AGY_RESPONSE) });
    const registry = new HostRegistry();
    registry.register({
      id: "dev-a",
      label: "Dev A",
      type: "local",
      connected: true,
      getInfo: () => ({
        id: "dev-a",
        label: "Dev A",
        type: "local",
        connected: true,
        models: catalog,
      }),
      createSession: (_id, config) => new FakeSession(config),
      restoreSession: (_id, state) => new FakeSession(state.config),
      destroySession: () => {},
    });

    const workspaces = new Map<string, Workspace>();
    const manager = localProjects(base, {
      transferEndpoint: () => () => Promise.reject(new Error("unused")),
      devices: () => registry.getAllInfo(),
      workspace: (id) => workspaces.get(id),
      workspaces: () => workspaces.values(),
      createWorkspace: (name, cwd, projectLink, hostId = "dev-a") => {
        const w = new Workspace(`ws-${workspaces.size + 1}`, name, "repo", hostId, cwd, registry);
        w.projectLink = projectLink;
        workspaces.set(w.id, w);
        return w;
      },
      addAgent: (w, name, model, avatar, color, effort) => {
        w.addAgent(name, model, avatar, color, {
          backend: backendForModel(model, catalog),
          effort,
        });
      },
      removeWorkspace: (id) => {
        workspaces.delete(id);
      },
      archiveWorkspace: () => true,
      restoreWorkspace: () => true,
      loadWorkspace: () => true,
      history: {
        search: () => Promise.resolve({ hits: [], more: false, pending: 0 }),
        read: () => Promise.resolve(null),
        entries: () => Promise.resolve([]),
        sql: () => Promise.resolve({ columns: [], rows: [], truncated: false }),
      },
      persistWorkspace: () => {},
      saveWorkspaceNow: () => {},
      workspaceChanged: () => {},
      broadcast: () => {},
      projectDefaults: () => ({ model: "agy/claude-opus-5-5", effort: "high" }),
    });

    const project = manager.create("DynamicProj", repoRoot, undefined, "dev-a");
    expect(project.leadWorkspaceId).toBeTruthy();
    const lead = workspaces.get(project.leadWorkspaceId!)!;
    expect([...lead.agents.values()][0].info.model).toBe("agy/claude-opus-5-5");

    const repoRoot2 = path.join(base, "repo2");
    fs.mkdirSync(repoRoot2, { recursive: true });
    const project2 = manager.create("DynamicProj2", repoRoot2, "agy/gemini-5-pro", "dev-a");
    const lead2 = workspaces.get(project2.leadWorkspaceId!)!;
    expect([...lead2.agents.values()][0].info.model).toBe("agy/gemini-5-pro");
    manager.close();
  });

  it("supports /goal for non-gpt- dynamic codex models via host catalog", async () => {
    const catalog = mergeModels(MODEL_OPTIONS, {
      codex: [
        {
          id: "o5-codex-mini",
          label: "o5 Codex Mini",
          backend: "codex",
          effortLevels: ["low", "medium", "high"],
          defaultEffort: "medium",
        },
      ],
    });
    const registry = new HostRegistry();
    registry.register({
      id: "dev-1",
      label: "Dev 1",
      type: "local",
      connected: true,
      getInfo: () => ({
        id: "dev-1",
        label: "Dev 1",
        type: "local",
        connected: true,
        models: catalog,
      }),
      createSession: (_id, config) => new FakeSession(config),
      restoreSession: (_id, state) => new FakeSession(state.config),
      destroySession: () => {},
    });
    const messages: string[] = [];
    const ws = new Workspace("ws-goal", "Goal", "proj", "dev-1", "/tmp/proj", registry, {
      onNewMessage: (_wsId, msg) => messages.push(msg.content),
      onStreamEvent: () => {},
      onMessageDone: () => {},
    });
    const agent = ws.addAgent("Codex", "o5-codex-mini", "✦", "#8ab4f8", {
      backend: "codex",
    });

    await ws.sendMessage("/goal show", agent.id);
    expect(messages.at(-1)).toContain("has no active goal");
    expect(messages.at(-1)).not.toContain("does not support goals");
  });

  it("does not crash ExecutionNode construction when autoStart discovers Codex models immediately", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-node-boot-"));
    fs.writeFileSync(
      path.join(dir, "config.toml"),
      `[server]\nenabled=false\n[node]\nenabled=true\nid="boot-test"\nurl="ws://127.0.0.1:1/api/node"\ntoken="${"x".repeat(43)}"\n`,
    );
    const seen: ModelOption[][] = [];
    const node = new ExecutionNode(dir, undefined, {
      autoStart: true,
      pollIntervalMs: 0,
      readCodex: () => ({
        signature: "boot-sig",
        models: [
          {
            id: "gpt-6.9-boot",
            label: "GPT-6.9 Boot",
            backend: "codex",
            effortLevels: ["low", "high"],
          },
        ],
      }),
      probeAgy: () => Promise.resolve(null),
      onChange: (models) => seen.push(models),
    });
    try {
      await new Promise((r) => setTimeout(r, 20));
      expect(seen.some((list) => list.some((m) => m.id === "gpt-6.9-boot"))).toBe(true);
    } finally {
      node.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
