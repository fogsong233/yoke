import { act, fireEvent, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { setLanguage } from "../src/i18n";
import { UsageClient, type UsageRequest } from "../src/state/usage-client";
import { ModelFingerprint } from "../src/usage/ModelFingerprint";

it("displays passive evidence without probing and requires a click for the manual check", async () => {
  setLanguage("zh-CN");
  const client = new UsageClient();
  const sent: UsageRequest[] = [];
  client.connect((frame) => {
    sent.push(frame);
  });
  const target = { workspaceId: "test", agentId: "agent" };
  const model = "model";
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
          status: "consistent",
          protocol: "agent-sdk",
          observedModels: [model],
          usageFields: ["inputTokens"],
          reasoning: null,
          stopReason: "end_turn",
        },
      });
    });
    expect(getComputedStyle(view.getByText(/结构一致/)).visibility).toBe("visible");
    fireEvent.click(view.getByRole("button", { name: "检测 API 端点" }));
    expect(sent.at(-1)?.type).toBe("fingerprint_run");
    fireEvent.click(view.getByRole("button", { name: "取消检测" }));
    expect(sent.at(-1)?.type).toBe("fingerprint_cancel");
    expect(getComputedStyle(await view.findByText("已取消检测。")).visibility).toBe("visible");
  } finally {
    view.unmount();
    client.disconnect();
    setLanguage("system");
  }
});
