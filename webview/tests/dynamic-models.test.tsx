// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { AddAgentDialog } from "../src/workspace/dialogs";
import { AgentPopover, type AgentPopoverActions } from "../src/workspace/AgentPopover";
import { ModelPicker, modelsForHost } from "../src/workspace/ModelPicker";
import { TaskDialog } from "../src/workspace/TaskDialog";
import {
  useServer,
  type AgentPreset,
  type HostInfo,
  type ModelOption,
  type Workspace,
} from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";

afterEach(cleanup);

const PRESETS: AgentPreset[] = [{ name: "Architect", avatar: "✦", color: "#8ab4f8" }];

const STATIC_MODELS: ModelOption[] = [
  {
    id: "agy/gemini-4-carbon",
    label: "Gemini 4 Carbon",
    backend: "agy",
    effort: "high",
    defaultEffort: "high",
    effortLevels: ["low", "medium", "high"],
  },
  {
    id: "gpt-6.3-astra",
    label: "GPT-6.3 Astra",
    backend: "codex",
    defaultEffort: "medium",
    effortLevels: ["low", "medium", "high"],
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    backend: "claude",
    effort: "xhigh",
    effortLevels: ["low", "medium", "high", "xhigh", "max"],
  },
];

const DEVICE_A_MODELS: ModelOption[] = [
  ...STATIC_MODELS,
  {
    id: "agy/claude-opus-5-5",
    label: "Claude Opus 5.5",
    backend: "agy",
    defaultEffort: "high",
    effortLevels: ["low", "medium", "high"],
  },
  {
    id: "gpt-6.5-nova",
    label: "GPT-6.5 Nova",
    backend: "codex",
    defaultEffort: "high",
    effortLevels: ["low", "medium", "high", "ultra"],
  },
];

describe("modelsForHost", () => {
  it("returns device-specific dynamic models and falls back to static models for older nodes", () => {
    const hosts: HostInfo[] = [
      { id: "dev-a", label: "Dev A", type: "remote", connected: true, models: DEVICE_A_MODELS },
      { id: "dev-b", label: "Dev B", type: "remote", connected: true },
    ];
    expect(modelsForHost(hosts, "dev-a", STATIC_MODELS)).toBe(DEVICE_A_MODELS);
    expect(modelsForHost(hosts, "dev-b", STATIC_MODELS)).toBe(STATIC_MODELS);
    expect(modelsForHost(hosts, "missing", STATIC_MODELS)).toBe(STATIC_MODELS);
  });
});

describe("ModelPicker and AddAgentDialog dynamic models", () => {
  it("renders dynamic agy Opus model and triggers refresh button", () => {
    const onRefresh = vi.fn();
    const onChange = vi.fn();
    const view = render(
      <ModelPicker
        models={DEVICE_A_MODELS}
        value="agy/gemini-4-carbon"
        open={true}
        onOpenChange={() => {}}
        onChange={onChange}
        onRefresh={onRefresh}
      />,
    );

    const opusOption = view.container.querySelector(
      '.model-picker-group[data-backend="agy"] .model-picker-option[data-model="agy/claude-opus-5-5"]',
    );
    expect(opusOption).not.toBeNull();
    expect(opusOption?.textContent).toContain("Claude Opus 5.5");

    const refreshBtn = view.getByRole("button", { name: "Refresh models" });
    fireEvent.click(refreshBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    view.rerender(
      <ModelPicker
        models={DEVICE_A_MODELS}
        value="agy/gemini-4-carbon"
        open={true}
        onOpenChange={() => {}}
        onChange={onChange}
        onRefresh={onRefresh}
        refreshing={true}
      />,
    );
    expect(
      (view.getByRole("button", { name: "Refresh models" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("lets AddAgentDialog pick agy/claude-opus-5-5 with agy effort levels and without Claude account field", () => {
    const onAdd = vi.fn();
    const onRefreshModels = vi.fn();
    const view = render(
      <AddAgentDialog
        presets={PRESETS}
        models={DEVICE_A_MODELS}
        accounts={["work"]}
        onRefreshModels={onRefreshModels}
        onClose={() => {}}
        onAdd={onAdd}
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Refresh models" }));
    expect(onRefreshModels).toHaveBeenCalledTimes(1);

    fireEvent.click(view.getByRole("button", { name: "Model" }));
    const opusOpt = view.container.querySelector(
      '.model-picker-option[data-model="agy/claude-opus-5-5"]',
    )!;
    fireEvent.click(opusOpt);

    // Backend is agy, NOT claude -> Claude account selector must stay hidden.
    expect(view.queryByLabelText("Account")).toBeNull();

    const effortSelect = view.getByLabelText("Reasoning effort") as HTMLSelectElement;
    expect(Array.from(effortSelect.options).map((o) => o.value)).toEqual([
      "",
      "low",
      "medium",
      "high",
    ]);
    fireEvent.change(effortSelect, { target: { value: "medium" } });

    fireEvent.click(view.getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledWith(
      "Architect",
      "agy/claude-opus-5-5",
      "✦",
      "#8ab4f8",
      undefined,
      "medium",
    );
  });
});

describe("TaskDialog multi-device dynamic models", () => {
  it("switches displayed models and effort levels per selected device and refreshes that device", () => {
    const onRefreshModels = vi.fn();
    const hosts = [
      {
        id: "dev-a",
        label: "Device A",
        connected: true,
        taskChat: true,
        models: DEVICE_A_MODELS,
      },
      {
        id: "dev-b",
        label: "Device B",
        connected: true,
        taskChat: true,
      },
    ];

    const view = render(
      <TaskDialog
        hosts={hosts}
        models={STATIC_MODELS}
        connected={true}
        preferredHostId="dev-a"
        onRefreshModels={onRefreshModels}
        onCreate={() => {}}
        onClose={() => {}}
      />,
    );

    const modelSelect = view.getByLabelText("Model") as HTMLSelectElement;
    expect(Array.from(modelSelect.options).map((o) => o.value)).toContain("gpt-6.5-nova");

    // Select dynamic model on Device A and check its dynamic effort levels.
    fireEvent.change(modelSelect, { target: { value: "gpt-6.5-nova" } });
    const effortSelect = view.getByLabelText("Reasoning effort") as HTMLSelectElement;
    expect(Array.from(effortSelect.options).map((o) => o.value)).toEqual([
      "",
      "low",
      "medium",
      "high",
      "ultra",
    ]);

    // Refresh calls onRefreshModels with Device A.
    fireEvent.click(view.getByRole("button", { name: "Refresh models" }));
    expect(onRefreshModels).toHaveBeenCalledWith("dev-a");

    // Switch to Device B (legacy node with no dynamic models -> falls back to STATIC_MODELS).
    fireEvent.change(view.getByLabelText("Device"), { target: { value: "dev-b" } });
    expect(Array.from(modelSelect.options).map((o) => o.value)).not.toContain("gpt-6.5-nova");
    expect(Array.from(modelSelect.options).map((o) => o.value)).toContain("gpt-6.3-astra");

    // Refresh now targets Device B.
    fireEvent.click(view.getByRole("button", { name: "Refresh models" }));
    expect(onRefreshModels).toHaveBeenCalledWith("dev-b");
  });
});

describe("AgentPopover dynamic model switching and refresh", () => {
  it("lists dynamic agy/claude-opus-5-5 for an agy agent and triggers model refresh", () => {
    const onSetModel = vi.fn();
    const onRefreshModels = vi.fn();
    const actions: AgentPopoverActions = {
      onStop: () => {},
      onStopAll: () => {},
      onStopTask: () => {},
      onCancelWake: () => {},
      onAddAgent: () => {},
      onClearContext: () => {},
      onRemoveAgent: () => {},
      onSetModel,
      onSetEffort: () => {},
    };
    const ws: Workspace = {
      id: "ws-1",
      name: "Work",
      project: "proj",
      hostId: "dev-a",
      cwd: "/tmp/proj",
      createdAt: 1,
      agents: [
        {
          id: "a1",
          name: "Agy",
          model: "agy/gemini-4-carbon",
          avatar: "✦",
          color: "#8ab4f8",
          isDefault: true,
          effort: "high",
          effortLevels: ["low", "medium", "high"],
        },
      ],
      messages: [],
    };

    const view = render(
      <AgentPopover
        session={ws}
        connected={true}
        models={DEVICE_A_MODELS}
        onRefreshModels={onRefreshModels}
        actions={actions}
        anchor={null}
        align="right"
        onClose={() => {}}
      />,
    );

    const modelSelect = view.getByLabelText("Agy's model") as HTMLSelectElement;
    expect(Array.from(modelSelect.options).map((o) => o.value)).toContain("agy/claude-opus-5-5");
    fireEvent.change(modelSelect, { target: { value: "agy/claude-opus-5-5" } });
    expect(onSetModel).toHaveBeenCalledWith("ws-1", "a1", "agy/claude-opus-5-5");

    fireEvent.click(view.getByRole("button", { name: "Refresh models" }));
    expect(onRefreshModels).toHaveBeenCalledTimes(1);
  });
});

describe("useServer.refreshModels disconnect guard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not stick in refreshing state when WebSocket is disconnected, and clears on models_refreshed or disconnect", () => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);

    const { result, unmount } = renderHook(() => useServer());
    const ws = FakeSocket.instances.at(-1)!;

    // Socket is still CONNECTING (not OPEN) -> must not mark refreshing or send.
    act(() => {
      result.current.refreshModels("dev-a");
    });
    expect(result.current.refreshingModels["dev-a"]).toBeUndefined();
    expect(ws.sent).toEqual([]);

    // Once OPEN -> sends refresh_models and marks dev-a refreshing.
    act(() => {
      ws.open();
      ws.receive({
        type: "init",
        workspaces: [],
        config: { presets: [], models: STATIC_MODELS, commands: [], hosts: {} },
        hosts: [{ id: "dev-a", label: "Dev A", type: "remote", connected: true }],
      });
    });
    act(() => {
      result.current.refreshModels("dev-a");
    });
    expect(result.current.refreshingModels["dev-a"]).toBe(true);
    expect(ws.frames()).toContainEqual({
      type: "refresh_models",
      hostId: "dev-a",
    });

    // models_refreshed clears the refreshing state.
    act(() => {
      ws.receive({ type: "models_refreshed", hostId: "dev-a", ok: true });
    });
    expect(result.current.refreshingModels["dev-a"]).toBeUndefined();

    // Disconnecting while a refresh is in flight clears refreshingModels.
    act(() => {
      result.current.refreshModels("dev-a");
    });
    expect(result.current.refreshingModels["dev-a"]).toBe(true);
    act(() => {
      ws.drop();
    });
    expect(result.current.refreshingModels).toEqual({});

    // Calling refreshModels while disconnected must remain idle.
    act(() => {
      result.current.refreshModels("dev-a");
    });
    expect(result.current.refreshingModels["dev-a"]).toBeUndefined();

    unmount();
  });
});
