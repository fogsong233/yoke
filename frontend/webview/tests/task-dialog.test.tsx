import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TaskDialog } from "../src/workspace/TaskDialog";
import type { HostInfo, ModelOption } from "../src/state/useServer";

type TaskHost = Pick<HostInfo, "id" | "label" | "connected"> & { taskChat?: boolean };

const host = (over: Partial<TaskHost> = {}): TaskHost => ({
  id: "desk",
  label: "Desktop",
  connected: true,
  taskChat: true,
  ...over,
});

const models: ModelOption[] = [
  { id: "c1", label: "Claude Opus", backend: "claude" },
  { id: "c2", label: "Claude Sonnet", backend: "claude" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", backend: "codex", effortLevels: ["low", "max"] },
  { id: "other", label: "Other", backend: "cursor" },
];

const deviceSelect = () => screen.getByLabelText<HTMLSelectElement>("Device");
const modelSelect = () => screen.getByLabelText<HTMLSelectElement>("Model");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TaskDialog", () => {
  const choices: ModelOption[] = [
    { ...models[0], effortLevels: ["low", "high"] },
    { ...models[1], effortLevels: ["low"] },
    models[2],
  ];
  const effort = () => screen.getByLabelText<HTMLSelectElement>("Reasoning effort");
  const choose = (field: HTMLSelectElement, value: string) =>
    fireEvent.change(field, { target: { value } });
  const setup = () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
    });
    return values;
  };
  const devices = [host({ id: "win" }), host({ id: "wsl" })];
  it.each([true, false])("filters stale non-Codex choices on Android (worker=%s)", (worker) => {
    const store = setup();
    store.set(
      "agent-team.task-choice.phone",
      JSON.stringify({ backend: "claude", model: "c1", effort: "high" }),
    );
    const onCreate = vi.fn();
    render(
      <TaskDialog
        hosts={[{ ...host({ id: "phone", label: "Android" }), codexOnly: true }, devices[0]]}
        preferredHostId="phone"
        models={choices}
        connected
        worker={worker}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );
    expect(modelSelect().value).toBe("");
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    expect(Array.from(modelSelect().options, (option) => option.value)).toEqual(["", models[2].id]);
    choose(deviceSelect(), "win");
    expect(screen.getByRole("option", { name: "Claude Opus" })).toBeTruthy();
    choose(deviceSelect(), "phone");
    choose(modelSelect(), models[2].id);
    choose(effort(), "max");
    fireEvent.click(screen.getByText("Start"));
    expect(onCreate).toHaveBeenCalledWith(expect.any(String), "phone", models[2].id, "max");
  });
  const dialog = (available = choices, worker = false, onCreate = vi.fn()) =>
    render(
      <TaskDialog
        hosts={devices}
        models={available}
        connected
        worker={worker}
        onCreate={onCreate}
        onClose={() => {}}
      />,
    );

  it.each([false, true])("explains local tool access before starting (worker=%s)", (worker) => {
    dialog(choices, worker);
    expect(screen.queryByText(/terminal access is off/i)).toBeNull();
    expect(screen.getByText(/run commands and access files on the selected device/i)).toBeTruthy();
    expect(screen.getByText(/cross-device search requires permission/i)).toBeTruthy();
    if (worker) expect(screen.getByText(/reporting to the leader starts off/i)).toBeTruthy();
  });

  it("remembers only submitted choices per device across remounts, including duplicate labels", () => {
    const store = setup();
    const create = vi.fn();
    dialog(choices, false, create);
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("");
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    choose(modelSelect(), "c1");
    expect(effort().value).toBe("");
    choose(effort(), "high");
    choose(deviceSelect(), "wsl");
    expect(modelSelect().value).toBe("");
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("high");
    expect(store.size).toBe(0);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Not for storage" } });
    fireEvent.click(screen.getByText("Start"));
    expect(create).toHaveBeenCalledWith("Not for storage", "win", "c1", "high");
    expect([...store.values()].join("")).not.toContain("Not for storage");
    cleanup();
    dialog();
    choose(deviceSelect(), "wsl");
    expect(modelSelect().value).toBe("");
    choose(modelSelect(), "c2");
    choose(effort(), "low");
    fireEvent.click(screen.getByText("Start"));
    cleanup();
    dialog();
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("high");
    choose(deviceSelect(), "wsl");
    expect(modelSelect().value).toBe("c2");
    expect(effort().value).toBe("low");
    choose(deviceSelect(), "win");
    choose(modelSelect(), "c2");
    expect(effort().value).toBe("");
    fireEvent.click(screen.getByText("Cancel"));
    cleanup();
    dialog();
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("high");
  });

  it("ignores stale model and effort, worker selections and failed submissions", () => {
    setup();
    dialog();
    choose(deviceSelect(), "win");
    choose(modelSelect(), "c1");
    choose(effort(), "high");
    fireEvent.click(screen.getByText("Start"));
    cleanup();
    dialog(choices, true);
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("");
    choose(modelSelect(), "c2");
    fireEvent.click(screen.getByText("Start"));
    cleanup();
    dialog([{ ...choices[0], effortLevels: ["low"] }]);
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("");
    cleanup();
    dialog([choices[1]]);
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("");
    cleanup();
    dialog(
      choices,
      false,
      vi.fn(() => false),
    );
    choose(deviceSelect(), "win");
    choose(modelSelect(), "c2");
    fireEvent.click(screen.getByText("Start"));
    cleanup();
    dialog();
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("high");
  });

  it("works without browser storage and when a remembered selection is corrupt", () => {
    const create = vi.fn();
    for (const getItem of [
      () => "{",
      () => {
        throw Error("blocked");
      },
    ]) {
      vi.stubGlobal("localStorage", {
        getItem,
        setItem: () => {
          throw Error("blocked");
        },
      });
      dialog(choices, false, create);
      choose(deviceSelect(), "win");
      expect(modelSelect().value).toBe("");
      choose(modelSelect(), "c2");
      fireEvent.click(screen.getByText("Start"));
      cleanup();
    }
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("enables Codex after choosing a device and remembers its harness and effort only for that device", () => {
    const store = setup();
    const create = vi.fn();
    dialog(models, false, create);
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("");
    expect([...modelSelect().options].map((o) => o.value)).toEqual([
      "",
      "gpt-6.2-sol",
      "c1",
      "c2",
      "other",
    ]);
    choose(modelSelect(), "gpt-6.2-sol");
    choose(effort(), "max");
    fireEvent.click(screen.getByText("Start"));
    expect(create).toHaveBeenCalledWith("Temporary conversation", "win", "gpt-6.2-sol", "max");
    expect(JSON.parse(store.get("agent-team.task-choice.win")!)).toEqual({
      backend: "codex",
      model: "gpt-6.2-sol",
      effort: "max",
    });
    cleanup();
    dialog();
    choose(deviceSelect(), "wsl");
    expect(modelSelect().value).toBe("");
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("gpt-6.2-sol");
    expect(effort().value).toBe("max");
  });

  it("keeps the initial list until a device is selected and creates a Claude conversation", () => {
    const onCreate = vi.fn();
    render(
      <TaskDialog
        hosts={[host({ id: "a", label: "Alpha" }), host({ id: "b", label: "Beta" })]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    expect([...modelSelect().options].map((o) => o.textContent)).toEqual(["Select a model"]);
    fireEvent.change(deviceSelect(), { target: { value: "b" } });
    fireEvent.change(modelSelect(), { target: { value: "c2" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Quick fix" } });
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Start"));
    expect(onCreate).toHaveBeenCalledWith("Quick fix", "b", "c2");
  });

  it("auto-selects the only task-capable device and defaults an empty title", () => {
    const onCreate = vi.fn();
    render(
      <TaskDialog
        hosts={[host()]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    expect(deviceSelect().value).toBe("desk");
    fireEvent.change(modelSelect(), { target: { value: "c1" } });
    fireEvent.click(screen.getByText("Start"));
    expect(onCreate).toHaveBeenCalledWith("Temporary conversation", "desk", "c1");
  });

  it("keeps the choice and disables Start while disconnected", () => {
    const onCreate = vi.fn();
    const props = {
      hosts: [host({ id: "a", label: "Alpha" }), host({ id: "b", label: "Beta" })],
      models,
      onClose: () => {},
      onCreate,
    };
    const { rerender } = render(<TaskDialog {...props} connected />);
    fireEvent.change(deviceSelect(), { target: { value: "a" } });
    fireEvent.change(modelSelect(), { target: { value: "c1" } });
    rerender(<TaskDialog {...props} connected={false} />);
    expect(deviceSelect().value).toBe("a");
    expect(deviceSelect().disabled).toBe(true);
    const start = screen.getByText<HTMLButtonElement>("Start");
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps a device that drops off selected instead of switching", () => {
    const onCreate = vi.fn();
    const { rerender } = render(
      <TaskDialog
        hosts={[host({ id: "a", label: "Alpha" }), host({ id: "b", label: "Beta" })]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    fireEvent.change(deviceSelect(), { target: { value: "a" } });
    fireEvent.change(modelSelect(), { target: { value: "c1" } });
    rerender(
      <TaskDialog
        hosts={[
          host({ id: "a", label: "Alpha", connected: false }),
          host({ id: "b", label: "Beta" }),
        ]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    expect(deviceSelect().value).toBe("a");
    expect(screen.getByText("Alpha · unavailable")).toBeTruthy();
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    rerender(
      <TaskDialog
        hosts={[host({ id: "b", label: "Beta" })]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    expect(deviceSelect().value).toBe("a");
    expect(deviceSelect().value).not.toBe("b");
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    fireEvent.click(screen.getByText("Start"));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("offers nothing when no device can run a task", () => {
    const onCreate = vi.fn();
    render(
      <TaskDialog
        hosts={[host({ connected: false }), host({ id: "l", label: "Laptop", taskChat: false })]}
        models={models}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    expect(deviceSelect().value).toBe("");
    expect([...deviceSelect().options].length).toBe(1);
    expect(screen.getByRole("status").textContent).toContain("No online device");
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    fireEvent.click(screen.getByText("Start"));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("distinguishes duplicate labels and prevents submission for a removed model", () => {
    const onCreate = vi.fn();
    const hosts = [host(), host({ id: "wsl" })];
    const dialog = (available: ModelOption[]) => (
      <TaskDialog
        hosts={hosts}
        models={available}
        connected
        onClose={() => {}}
        onCreate={onCreate}
      />
    );
    const { rerender } = render(dialog(models));
    expect([...deviceSelect().options].map((o) => o.textContent)).toEqual([
      "Select a device",
      "Desktop (desk)",
      "Desktop (wsl)",
    ]);
    fireEvent.change(deviceSelect(), { target: { value: "wsl" } });
    fireEvent.change(modelSelect(), { target: { value: "c1" } });
    rerender(dialog(models.slice(1)));
    expect(modelSelect().value).toBe("");
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
    fireEvent.submit(modelSelect().form!);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("closes on Cancel, Escape and the overlay", () => {
    const onClose = vi.fn();
    const mk = () =>
      render(
        <TaskDialog
          hosts={[host()]}
          models={models}
          connected
          onClose={onClose}
          onCreate={() => {}}
        />,
      );
    mk();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    mk();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    cleanup();
    const view = mk();
    fireEvent.mouseDown(view.container.querySelector(".dialog-overlay")!);
    fireEvent.click(view.container.querySelector(".dialog-overlay")!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("preselects the preferred device for a worker among several", () => {
    const create = vi.fn();
    const hosts = [host({ id: "a", label: "Alpha" }), host({ id: "b", label: "Beta" })];
    render(
      <TaskDialog
        hosts={hosts}
        models={models}
        connected
        worker
        preferredHostId="b"
        onCreate={create}
        onClose={() => {}}
      />,
    );
    expect(deviceSelect().value).toBe("b");
    fireEvent.change(modelSelect(), { target: { value: "c1" } });
    fireEvent.click(screen.getByText("Start"));
    expect(create).toHaveBeenCalledWith("Worker", "b", "c1");
  });

  it("does not fall back to the single ready device when the preferred one is unavailable", () => {
    render(
      <TaskDialog
        hosts={[
          host({ id: "a", label: "Alpha", connected: false }),
          host({ id: "b", label: "Beta" }),
        ]}
        models={models}
        connected
        worker
        preferredHostId="a"
        onCreate={vi.fn()}
        onClose={() => {}}
      />,
    );
    expect(deviceSelect().value).toBe("a");
    expect(screen.getByText("Alpha · unavailable")).toBeTruthy();
    expect(screen.getByText<HTMLButtonElement>("Start").disabled).toBe(true);
  });

  it("keeps a worker's per-device model, effort and title while switching devices", () => {
    const create = vi.fn();
    render(
      <TaskDialog
        hosts={[host({ id: "win" }), host({ id: "wsl" })]}
        models={choices}
        connected
        worker
        preferredHostId="win"
        onCreate={create}
        onClose={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Fix it" } });
    choose(modelSelect(), "c1");
    choose(effort(), "high");
    choose(deviceSelect(), "wsl");
    expect(modelSelect().value).toBe("");
    choose(modelSelect(), "gpt-6.2-sol");
    choose(effort(), "max");
    choose(deviceSelect(), "win");
    expect(modelSelect().value).toBe("c1");
    expect(effort().value).toBe("high");
    fireEvent.click(screen.getByText("Start"));
    expect(create).toHaveBeenCalledWith("Fix it", "win", "c1", "high");
  });

  it("never stores a worker's choice for temporary conversations", () => {
    const store = setup();
    render(
      <TaskDialog
        hosts={[host({ id: "win" })]}
        models={models}
        connected
        worker
        preferredHostId="win"
        onCreate={vi.fn()}
        onClose={() => {}}
      />,
    );
    fireEvent.change(modelSelect(), { target: { value: "c2" } });
    fireEvent.click(screen.getByText("Start"));
    expect(store.size).toBe(0);
  });

  it("distinguishes duplicate device labels and preselects the preferred one for a worker", () => {
    render(
      <TaskDialog
        hosts={[host(), host({ id: "wsl" })]}
        models={models}
        connected
        worker
        preferredHostId="wsl"
        onCreate={vi.fn()}
        onClose={() => {}}
      />,
    );
    expect(deviceSelect().value).toBe("wsl");
    expect([...deviceSelect().options].map((o) => o.textContent)).toEqual([
      "Select a device",
      "Desktop (desk)",
      "Desktop (wsl)",
    ]);
  });
});
