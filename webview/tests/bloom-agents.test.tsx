import { render } from "./renderExpressive";
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPopover, type AgentPopoverActions } from "../src/workspace/AgentPopover";
import { AddAgentDialog } from "../src/workspace/dialogs";
import { LookSheet } from "../src/ui/Sheet";
import type { ModelOption, Workspace } from "../src/state/useServer";

const levels = ["medium", "xhigh"];
const models: ModelOption[] = [
  { id: "gpt-6.3-astra", label: "Astra", backend: "codex", effortLevels: levels },
  { id: "gpt-6.2", label: "GPT 6.2", backend: "codex" },
  { id: "claude-opus-5-5", label: "Opus", backend: "claude", effortLevels: levels },
];

const session: Workspace = {
  id: "w",
  name: "Notes",
  project: "Notes",
  hostId: "local",
  cwd: "/notes",
  git: null,
  pr: null,
  messages: [],
  createdAt: 0,
  lastMessageAt: 0,
  agents: [
    {
      id: "a",
      name: "Nova",
      avatar: "N",
      color: "#5953cd",
      isDefault: true,
      model: models[0].id,
      effort: "xhigh",
      effortLevels: levels,
      context: { tokens: 75000, window: 125000 },
      busy: true,
      state: "working",
      backgroundTasks: [{ id: "task", type: "local_bash", description: "Run tests", since: 1 }],
    },
    {
      id: "b",
      name: "Iris",
      avatar: "I",
      color: "#bc557f",
      isDefault: false,
      model: models[2].id,
      account: "Studio",
      effort: "medium",
      wake: { reason: "Check results", at: Date.now() + 60000 },
    },
  ],
};

function show(archive = false, onClose = vi.fn()) {
  const actions: AgentPopoverActions = {
    onStop: vi.fn(),
    onStopAll: vi.fn(),
    onStopTask: vi.fn(),
    onCancelWake: vi.fn(),
    onAddAgent: vi.fn(),
    onRemoveAgent: vi.fn(),
    onClearContext: vi.fn(),
    onSetModel: vi.fn(),
    onSetEffort: vi.fn(),
  };
  const view = render(
    <AgentPopover
      expressive
      connected
      anchor={null}
      align="right"
      session={archive ? { ...session, archivedAt: 1 } : session}
      models={models}
      actions={actions}
      onClose={onClose}
    />,
  );
  return { actions, ...view };
}

function captureExit(sheet: HTMLElement, scrim = sheet.parentElement!) {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const slide = vi.fn(() => ({ finished }));
  const fade = vi.fn();
  Object.defineProperty(sheet, "animate", { value: slide });
  Object.defineProperty(scrim, "animate", { value: fade });
  return { slide, fade, finish };
}

describe("Bloom sheet dismissal", () => {
  it("keeps the Appearance overlay until the slide finishes and ignores repeated dismissal", async () => {
    const close = vi.fn();
    const { getByRole } = render(<LookSheet close={close} />);
    const sheet = getByRole("dialog");
    const { slide, fade, finish } = captureExit(sheet);
    fireEvent.click(getByRole("button", { name: "Done" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(sheet.inert).toBe(true);
    expect(slide).toHaveBeenCalledOnce();
    expect(sheet.parentElement?.hasAttribute("data-sheet-closing")).toBe(true);
    expect(fade).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    finish();
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps the drag offset through lost capture while the agent sheet exits", async () => {
    const close = vi.fn();
    const view = show(false, close);
    const sheet = view.getByRole("dialog");
    const { slide, fade, finish } = captureExit(
      sheet,
      view.container.querySelector<HTMLElement>(".agent-popover-scrim")!,
    );
    const handle = view.getByText("Session activity");
    const pointer = (type: string, clientY: number) =>
      fireEvent(
        handle,
        Object.assign(new Event(type, { bubbles: true }), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          clientY,
        }),
      );
    pointer("pointerdown", 100);
    pointer("pointermove", 248);
    pointer("pointerup", 248);
    pointer("lostpointercapture", 248);
    expect(sheet.style.translate).toBe("0 148px");
    expect(slide).toHaveBeenCalledWith(
      [
        expect.objectContaining({ translate: "0 148px" }),
        expect.objectContaining({ translate: "0 105%" }),
      ],
      expect.anything(),
    );
    expect(fade).toHaveBeenCalledExactlyOnceWith(
      [{ opacity: 1 }, { opacity: 0 }],
      expect.objectContaining({ duration: 245 }),
    );
    expect(close).not.toHaveBeenCalled();
    finish();
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
  });

  it("submits Add Agent only once while the sheet is exiting", async () => {
    const onAdd = vi.fn(),
      onClose = vi.fn();
    const { getByRole } = render(
      <AddAgentDialog
        expressive
        models={models}
        accounts={[]}
        presets={[]}
        onClose={onClose}
        onAdd={onAdd}
      />,
    );
    const { finish } = captureExit(getByRole("dialog"));
    const add = getByRole("button", { name: "Add" });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(onAdd).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    finish();
    await Promise.resolve();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("dismisses synchronously without motion when reduced motion is requested", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") }));
    try {
      const close = vi.fn();
      const view = show(false, close);
      const { slide } = captureExit(view.getByRole("dialog"));
      fireEvent.click(view.getByRole("button", { name: "Close Session activity" }));
      expect(slide).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Bloom session activity", () => {
  it("keeps effort alongside model inside the context meter and dispatches both changes", () => {
    const { actions, getByRole } = show();
    const nova = within(getByRole("region", { name: "Nova" }));
    const model = nova.getByRole("combobox", { name: "Nova's model" });
    const effort = nova.getByRole("combobox", { name: "Nova's reasoning effort" });
    const group = model.closest(".ap-model-config");
    expect(group?.contains(effort)).toBe(true);
    expect(group?.closest(".bloom-meter")?.querySelector(".bloom-usage")?.textContent).toContain(
      "60%",
    );
    expect((effort as HTMLSelectElement).value).toBe("xhigh");
    fireEvent.change(effort, { target: { value: "medium" } });
    fireEvent.change(model, { target: { value: "gpt-6.2" } });
    expect(actions.onSetEffort).toHaveBeenCalledWith("w", "a", "medium");
    expect(actions.onSetModel).toHaveBeenCalledWith("w", "a", "gpt-6.2");
  });
  it("retains session controls, individual tasks and scheduled wake-ups under filtering", () => {
    const { actions, getByRole, getByText, queryByText } = show();
    const tap = (name: string) => fireEvent.click(getByRole("button", { name }));
    tap("Stop Run tests");
    tap("Stop turns");
    expect(actions.onStop).toHaveBeenCalledWith("w");
    expect(actions.onStopAll).not.toHaveBeenCalled();
    tap("Stop everything");
    tap("Add agent");
    expect(actions.onStopTask).toHaveBeenCalledWith("w", "a", "task");
    expect(actions.onStopAll).toHaveBeenCalledWith("w");
    expect(actions.onAddAgent).toHaveBeenCalledWith("w");
    fireEvent.click(getByRole("tab", { name: /Iris/ }));
    expect(queryByText("Run tests")).toBeNull();
    expect(getByText("@Studio")).toBeTruthy();
    tap("Cancel");
    expect(actions.onCancelWake).toHaveBeenCalledWith("w", "b");
  });
  it("keeps read-only effort in the meter for archives without live actions", () => {
    const { queryByRole, getByText } = show(true);
    expect(getByText("xhigh").closest(".ap-model-config")).toBeTruthy();
    expect(queryByRole("button", { name: "Add agent" })).toBeNull();
    expect(queryByRole("combobox")).toBeNull();
  });
  it("opens without focusing the keyboard and submits preset, model, effort and account", () => {
    const onClose = vi.fn(),
      onAdd = vi.fn();
    const view = render(
      <AddAgentDialog
        expressive
        models={models}
        presets={session.agents}
        accounts={["Studio"]}
        onAdd={onAdd}
        onClose={onClose}
      />,
    );
    const { getByRole } = view;
    expect(document.activeElement).toBe(getByRole("dialog", { name: "Add Agent" }));
    const iris = getByRole("button", { name: "Iris" });
    fireEvent.click(iris);
    expect(iris.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(getByRole("button", { name: "Model" }));
    fireEvent.click(getByRole("button", { name: /Claude/ }));
    fireEvent.click(getByRole("option", { name: "Opus" }));
    fireEvent.change(getByRole("combobox", { name: "Reasoning effort" }), {
      target: { value: "xhigh" },
    });
    fireEvent.change(getByRole("combobox", { name: /Account/ }), { target: { value: "Studio" } });
    fireEvent.click(getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledWith(
      "Iris",
      "claude-opus-5-5",
      "I",
      "#bc557f",
      "Studio",
      "xhigh",
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});
