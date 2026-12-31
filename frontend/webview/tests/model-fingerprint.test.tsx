import { act, fireEvent, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { setLanguage } from "../src/i18n";
import { UsageClient, type UsageRequest } from "../src/state/usage-client";
import { ModelFingerprint } from "../src/usage/ModelFingerprint";

it("displays passive evidence, syncs the Dubias bank, cancels checks, and renders mismatch results", async () => {
  setLanguage("zh-CN");
  const client = new UsageClient();
  const sent: UsageRequest[] = [];
  client.connect((frame) => {
    sent.push(frame);
  });
  const target = { workspaceId: "test", agentId: "agent" };
  const model = "gpt-6.2-astra";
  const view = render(<ModelFingerprint client={client} target={target} model={model} />);
  try {
    expect(sent.map((frame) => frame.type)).toEqual(["fingerprint_get"]);
    act(() => {
      client.receive({
        type: "fingerprint_passive",
        ...target,
        model,
        timestamp: 100,
        evidence: {
          status: "mismatch",
          protocol: "app-server",
          observedModels: [model],
          usageFields: ["inputTokens"],
          reasoning: null,
          stopReason: "completed",
          route: {
            kind: "custom-endpoint",
            endpointOrigin: "https://relay.example",
            reportedProvider: "relay",
          },
          anomalies: ["inline-think-markup"],
        },
      });
    });
    expect(getComputedStyle(view.getByText(/结构不一致/)).visibility).toBe("visible");
    expect(view.getByText(/https:\/\/relay\.example/)).toBeTruthy();
    expect(view.getByText(/内嵌 <think> 标签/)).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "同步指纹库" }));
    const syncFrame = sent.at(-1);
    expect(syncFrame).toMatchObject({ type: "fingerprint_sync", ...target });
    if (syncFrame?.type !== "fingerprint_sync") throw new Error("expected fingerprint_sync");
    act(() => {
      client.receive({
        type: "fingerprint_sync_result",
        requestId: syncFrame.requestId,
        ...target,
        outcome: {
          status: "synced",
          builtAt: "2026-12-30T05:56:00.421Z",
          modelCount: 90,
          updated: true,
          source: "https://lm.ikale.io/data/",
        },
      });
    });
    expect(await view.findByText(/已同步 90 个模型（构建于 2026-12-30）/)).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "检测模型" }));
    expect(sent.at(-1)?.type).toBe("fingerprint_run");
    expect(sent.at(-1)).not.toHaveProperty("calibrate");
    fireEvent.click(view.getByRole("button", { name: "取消检测" }));
    expect(sent.at(-1)?.type).toBe("fingerprint_cancel");
    expect(getComputedStyle(await view.findByText("已取消检测。")).visibility).toBe("visible");

    fireEvent.click(view.getByRole("button", { name: "检测模型" }));
    const runFrame = sent.at(-1);
    if (runFrame?.type !== "fingerprint_run") throw new Error("expected fingerprint_run");
    act(() => {
      client.receive({
        type: "fingerprint_report",
        requestId: runFrame.requestId,
        ...target,
        outcome: {
          status: "completed",
          report: {
            mode: "harness",
            endpoint: "harness:codex",
            model: "gpt-6.2-astra",
            confidence: "high",
            evidence: {
              status: "mismatch",
              protocol: "app-server",
              observedModels: ["gpt-6.2-astra"],
              usageFields: ["inputTokens", "outputTokens"],
              reasoning: null,
              stopReason: "completed",
            },
            dubias: {
              builtAt: "2026-12-30T05:56:00.421Z",
              bankModelCount: 90,
              decision: "scored",
              prediction: "gpt-6-luna",
              predictionName: "gpt-6-luna",
              familyPrediction: "gpt",
              familyPredictionName: "GPT",
              probability: 0.942,
              probabilityStatus: "reference_calibrated",
              rankingScore: 1.842,
              usedOutputs: 3,
              totalChallenges: 3,
              strict: false,
              replayDetected: false,
              autocorrelation: -0.45,
              smallStepShare: 0.02,
              modelLike: true,
              claimVerdict: "mismatched",
              claimedInBank: true,
              claimedRank: 4,
              claimedProbability: 0.012,
              candidates: [
                {
                  model: "gpt-6-luna",
                  displayName: "gpt-6-luna",
                  family: "gpt",
                  familyName: "GPT",
                  score: 1.842,
                  probability: 0.942,
                },
              ],
              diagnostics: [],
            },
            dimensions: [{ dimension: "dubias-ranking", status: "mismatch" }],
          },
        },
      });
    });
    expect(await view.findByText(/高置信度/)).toBeTruthy();
    expect(view.getByText(/疑似被替换/)).toBeTruthy();
    expect(view.getByText(/预测 gpt-6-luna（GPT） · 94\.2%/)).toBeTruthy();
    expect(view.getByText(/3\/3 条有效回答 · 90 个模型（构建于 2026-12-30）/)).toBeTruthy();
    expect(view.getByText(/gpt-6-luna · 得分 1\.842 · 94\.2%/)).toBeTruthy();
    expect(view.getByText(/Dubias 模型排名 · 不匹配/)).toBeTruthy();
  } finally {
    view.unmount();
    client.disconnect();
    setLanguage("system");
  }
});

it("renders replay/out-of-bank warnings, active route/anomalies, legacy mode inference, and clears active probe on model switch", async () => {
  setLanguage("en");
  const client = new UsageClient();
  const sent: UsageRequest[] = [];
  client.connect((frame) => {
    sent.push(frame);
  });
  const target = { workspaceId: "ws-active", agentId: "agent-active" };
  const view = render(<ModelFingerprint client={client} target={target} model="m1" />);
  try {
    fireEvent.click(view.getByRole("button", { name: "Check model" }));
    const firstRun = sent.at(-1);
    expect(firstRun).toMatchObject({ type: "fingerprint_run", expectedModel: "m1" });
    view.rerender(<ModelFingerprint client={client} target={target} model="m2" />);
    fireEvent.click(view.getByRole("button", { name: "Check model" }));
    const secondRun = sent.at(-1);
    expect(secondRun).toMatchObject({ type: "fingerprint_run", expectedModel: "m2" });
    if (secondRun?.type !== "fingerprint_run") throw new Error("expected second fingerprint_run");

    act(() => {
      client.receive({
        type: "fingerprint_report",
        requestId: secondRun.requestId,
        ...target,
        outcome: {
          status: "completed",
          report: {
            endpoint: "https://api.example.test",
            model: "m2",
            confidence: "low",
            route: { kind: "proxied", proxied: true, reportedProvider: "relay-x" },
            evidence: {
              status: "mismatch",
              protocol: "messages",
              observedModels: ["m2"],
              usageFields: ["inputTokens", "outputTokens"],
              reasoning: null,
              stopReason: "end_turn",
              anomalies: ["inline-think-markup", "missing-thinking-signature"],
            },
            dubias: {
              builtAt: "2026-12-30T05:56:00.421Z",
              bankModelCount: 90,
              decision: "scored",
              prediction: "gpt-6-luna",
              predictionName: "gpt-6-luna",
              familyPrediction: "gpt",
              familyPredictionName: "GPT",
              probability: null,
              probabilityStatus: "unavailable",
              rankingScore: 1.2,
              usedOutputs: 3,
              totalChallenges: 3,
              strict: false,
              replayDetected: true,
              anomalousSamples: [2],
              autocorrelation: -0.4,
              smallStepShare: 0.03,
              modelLike: true,
              claimVerdict: "replay",
              claimedInBank: false,
              claimedRank: null,
              claimedProbability: null,
              candidates: [
                {
                  model: "gpt-6-luna",
                  displayName: "gpt-6-luna",
                  family: "gpt",
                  familyName: "GPT",
                  score: 1.2,
                  probability: null,
                },
              ],
              diagnostics: [],
            },
            dimensions: [{ dimension: "dubias-replay", status: "mismatch" }],
          },
        },
      });
    });
    expect(await view.findByText(/Possible replay detected/)).toBeTruthy();
    expect(view.getByText(/Repeated number sequences detected/)).toBeTruthy();
    expect(view.getByText(/sample\(s\): 2\./)).toBeTruthy();
    expect(view.getByText(/Direct endpoint/)).toBeTruthy();
    expect(view.getByText(/relay-x/)).toBeTruthy();
    expect(view.getByText(/Inline <think> tag leaked in reply/)).toBeTruthy();
    expect(view.getByText(/Thinking block missing signature/)).toBeTruthy();
    expect(view.getByText(/gpt-6-luna · score 1\.200/)).toBeTruthy();
    expect(view.getByText(/Dubias replay check · Mismatch/)).toBeTruthy();

    expect(sent).toContainEqual({
      type: "fingerprint_cancel",
      requestId: firstRun?.type === "fingerprint_run" ? firstRun.requestId : "",
    });
    view.rerender(<ModelFingerprint client={client} target={target} model="m1" />);
    expect(view.queryByText("Check cancelled.")).toBeNull();
    expect(view.queryByText(/Possible replay detected/)).toBeNull();

    // Switching models while sync is in flight must abort and clear syncing state on return.
    fireEvent.click(view.getByRole("button", { name: "Sync reference bank" }));
    const syncRun = sent.at(-1);
    expect(syncRun).toMatchObject({ type: "fingerprint_sync", ...target });
    fireEvent.click(view.getByRole("button", { name: "Cancel sync" }));
    expect(sent.at(-1)).toMatchObject({
      type: "fingerprint_cancel",
      requestId: syncRun?.type === "fingerprint_sync" ? syncRun.requestId : "",
    });
    expect(await view.findByText("Check cancelled.")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Sync reference bank" }));
    view.rerender(<ModelFingerprint client={client} target={target} model="m2" />);
    view.rerender(<ModelFingerprint client={client} target={target} model="m1" />);
    expect(
      (view.getByRole("button", { name: "Sync reference bank" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((view.getByRole("button", { name: "Check model" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  } finally {
    view.unmount();
    client.disconnect();
    setLanguage("system");
  }
});
