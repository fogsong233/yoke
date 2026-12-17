import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { TaskSearchDialog } from "../src/workspace/TaskSearchDialog";
import type { HostInfo } from "../src/state/useServer";
import type { ShareInfo } from "../../service/src/protocol/shares";

const version = "11111111-1111-4111-8111-111111111111";
const share = (over: Partial<ShareInfo> = {}): ShareInfo => ({
  id: "docs",
  version,
  label: "docs",
  ...over,
});

const host = (over: Partial<HostInfo> = {}): HostInfo => ({
  id: "desk",
  label: "Desktop",
  type: "local",
  connected: true,
  shares: [share()],
  ...over,
});

const agents = [
  { id: "w1", name: "Worker" },
  { id: "w2", name: "Watcher" },
];

const agentSelect = () => screen.getByLabelText<HTMLSelectElement>("Agent");
const allow = () => screen.getByText<HTMLButtonElement>("Allow once");

function open(over: Partial<ComponentProps<typeof TaskSearchDialog>> = {}) {
  const onGrant = vi.fn();
  const onClose = vi.fn();
  const ui = render(
    <TaskSearchDialog
      hosts={[host()]}
      agents={agents}
      onGrant={onGrant}
      onClose={onClose}
      {...over}
    />,
  );
  return { ...ui, onGrant, onClose };
}

afterEach(cleanup);

describe("TaskSearchDialog", () => {
  it("auto-selects a lone agent and grants one search without closing", () => {
    const { onGrant, onClose } = open({ agents: [{ id: "w1", name: "Worker" }] });
    expect(agentSelect().value).toBe("w1");
    fireEvent.change(screen.getByLabelText("Desktop"), { target: { value: "docs" } });
    fireEvent.click(allow());
    expect(onGrant).toHaveBeenCalledWith("w1", [{ device: "desk", share: "docs", version }]);
    expect(onClose).not.toHaveBeenCalled();
    expect(allow()).toBeTruthy();
  });

  it("waits for an explicit agent when several exist", () => {
    const { onGrant } = open();
    expect(agentSelect().value).toBe("");
    expect(allow().disabled).toBe(true);
    fireEvent.change(agentSelect(), { target: { value: "w2" } });
    fireEvent.change(screen.getByLabelText("Desktop"), { target: { value: "docs" } });
    expect(allow().disabled).toBe(false);
    fireEvent.click(allow());
    expect(onGrant).toHaveBeenCalledWith("w2", [{ device: "desk", share: "docs", version }]);
  });

  it("stays disabled until a folder is picked", () => {
    const { onGrant } = open({ agents: [{ id: "w1", name: "Worker" }] });
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
  });

  it("grants one folder on each picked device", () => {
    const { onGrant } = open({
      agents: [{ id: "w1", name: "Worker" }],
      hosts: [
        host({ id: "a", label: "Alpha", shares: [share({ id: "docs" }), share({ id: "notes" })] }),
        host({ id: "b", label: "Beta", shares: [share({ id: "music" })] }),
      ],
    });
    fireEvent.change(screen.getByLabelText("Alpha"), { target: { value: "notes" } });
    fireEvent.change(screen.getByLabelText("Beta"), { target: { value: "music" } });
    fireEvent.click(allow());
    expect(onGrant).toHaveBeenCalledWith("w1", [
      { device: "a", share: "notes", version },
      { device: "b", share: "music", version },
    ]);
  });

  it("offers only online devices, and no folder when a device shares none", () => {
    open({
      agents: [{ id: "w1", name: "Worker" }],
      hosts: [
        host({ id: "off", label: "Offline", connected: false }),
        host({ id: "bare", label: "Bare", shares: [] }),
        host({ id: "a", label: "Alpha" }),
      ],
    });
    expect(screen.queryByLabelText("Offline")).toBeNull();
    const bare = screen.getByLabelText<HTMLSelectElement>("Bare");
    expect([...bare.options].map((o) => o.textContent)).toEqual(["No shared folders"]);
    expect(screen.getByLabelText<HTMLSelectElement>("Alpha").value).toBe("");
    expect(allow().disabled).toBe(true);
  });

  it("shows every online device and caps the grant at four picks", () => {
    const { onGrant } = open({
      agents: [{ id: "w1", name: "Worker" }],
      hosts: ["a", "b", "c", "d", "e", "f"].map((id) => host({ id, label: id })),
    });
    for (const id of ["a", "b", "c", "d", "e", "f"]) expect(screen.getByLabelText(id)).toBeTruthy();
    for (const id of ["a", "b", "c", "d"])
      fireEvent.change(screen.getByLabelText(id), { target: { value: "docs" } });
    expect(allow().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("e"), { target: { value: "docs" } });
    expect(screen.getByRole("status").textContent).toBe("Pick at most four devices.");
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
  });

  it("appends the id to duplicate device labels", () => {
    open({
      agents: [{ id: "w1", name: "Worker" }],
      hosts: [host({ id: "a" }), host({ id: "b" })],
    });
    expect(screen.getByLabelText("Desktop (a)")).toBeTruthy();
    expect(screen.getByLabelText("Desktop (b)")).toBeTruthy();
  });

  it("appends the id to duplicate agent names", () => {
    open({
      hosts: [],
      agents: [
        { id: "a", name: "Worker" },
        { id: "b", name: "Worker" },
      ],
    });
    expect([...agentSelect().options].map((o) => o.textContent)).toEqual([
      "Select an agent",
      "Worker (a)",
      "Worker (b)",
    ]);
  });

  it("keeps a picked device that goes offline until it is cleared", () => {
    const props = {
      agents: [{ id: "w1", name: "Worker" }],
      hosts: [host({ id: "a", label: "Alpha" })],
    };
    const { rerender, onGrant } = open(props);
    fireEvent.change(screen.getByLabelText("Alpha"), { target: { value: "docs" } });
    rerender(
      <TaskSearchDialog
        {...props}
        onGrant={onGrant}
        onClose={() => {}}
        hosts={[host({ id: "a", label: "Alpha", connected: false })]}
      />,
    );
    const select = screen.getByLabelText<HTMLSelectElement>("Alpha · unavailable");
    expect(select.value).toBe("docs");
    expect(select.options[0].textContent).toBe("Clear selection");
    expect(select.options[0].disabled).toBe(false);
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "" } });
    expect(screen.queryByLabelText("Alpha · unavailable")).toBeNull();
  });

  it("keeps a pick whose share vanished and refuses to grant", () => {
    const props = { agents: [{ id: "w1", name: "Worker" }], hosts: [host()] };
    const { rerender, onGrant } = open(props);
    fireEvent.change(screen.getByLabelText("Desktop"), { target: { value: "docs" } });
    rerender(
      <TaskSearchDialog
        {...props}
        onGrant={onGrant}
        onClose={() => {}}
        hosts={[host({ shares: [share({ id: "other", label: "other" })] })]}
      />,
    );
    const select = screen.getByLabelText<HTMLSelectElement>("Desktop");
    expect(select.value).toBe("docs");
    expect(screen.getByText("docs · unavailable")).toBeTruthy();
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
  });

  it("rejects a pick whose share version changed, until it is picked again", () => {
    const v2 = "22222222-2222-4222-8222-222222222222";
    const props = { agents: [{ id: "w1", name: "Worker" }], hosts: [host()] };
    const { rerender, onGrant } = open(props);
    fireEvent.change(screen.getByLabelText("Desktop"), { target: { value: "docs" } });
    rerender(
      <TaskSearchDialog
        {...props}
        onGrant={onGrant}
        onClose={() => {}}
        hosts={[host({ shares: [share({ version: v2 })] })]}
      />,
    );
    const select = screen.getByLabelText<HTMLSelectElement>("Desktop");
    expect(select.value).toBe("docs");
    expect(screen.getByText("docs · unavailable")).toBeTruthy();
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.change(select, { target: { value: "docs" } });
    expect(allow().disabled).toBe(false);
    fireEvent.click(allow());
    expect(onGrant).toHaveBeenCalledWith("w1", [{ device: "desk", share: "docs", version: v2 }]);
  });

  it("clears a picked folder with the clear option", () => {
    const { onGrant } = open({ agents: [{ id: "w1", name: "Worker" }] });
    const select = screen.getByLabelText<HTMLSelectElement>("Desktop");
    fireEvent.change(select, { target: { value: "docs" } });
    expect(allow().disabled).toBe(false);
    fireEvent.change(select, { target: { value: "" } });
    expect(select.value).toBe("");
    expect(allow().disabled).toBe(true);
    fireEvent.click(allow());
    expect(onGrant).not.toHaveBeenCalled();
  });

  it("lets a pick on a vanished device be removed instead of blocking", () => {
    const props = {
      agents: [{ id: "w1", name: "Worker" }],
      hosts: [host({ id: "a", label: "Alpha" })],
    };
    const { rerender, onGrant } = open(props);
    fireEvent.change(screen.getByLabelText("Alpha"), { target: { value: "docs" } });
    rerender(<TaskSearchDialog {...props} onGrant={onGrant} onClose={() => {}} hosts={[]} />);
    const select = screen.getByLabelText<HTMLSelectElement>("a · unavailable");
    expect(select.value).toBe("docs");
    expect(screen.getByText("docs · unavailable")).toBeTruthy();
    expect(allow().disabled).toBe(true);
    fireEvent.change(select, { target: { value: "" } });
    expect(screen.queryByLabelText("a · unavailable")).toBeNull();
  });

  it("keeps a chosen agent that vanished and refuses to grant", () => {
    const props = { hosts: [host()], agents };
    const { rerender, onGrant } = open(props);
    fireEvent.change(agentSelect(), { target: { value: "w2" } });
    fireEvent.change(screen.getByLabelText("Desktop"), { target: { value: "docs" } });
    rerender(
      <TaskSearchDialog
        {...props}
        onGrant={onGrant}
        onClose={() => {}}
        agents={[{ id: "w1", name: "Worker" }]}
      />,
    );
    expect(agentSelect().value).toBe("w2");
    expect(screen.getByText("w2 · unavailable")).toBeTruthy();
    expect(allow().disabled).toBe(true);
  });

  it("reports when no device is online", () => {
    open({ agents: [{ id: "w1", name: "Worker" }], hosts: [host({ connected: false })] });
    expect(screen.getByRole("status").textContent).toBe("No online devices.");
    expect(allow().disabled).toBe(true);
  });

  it("closes on Cancel, Escape and the overlay", () => {
    const onClose = vi.fn();
    const mk = () =>
      render(
        <TaskSearchDialog
          hosts={[host()]}
          agents={[{ id: "w1", name: "Worker" }]}
          onGrant={() => {}}
          onClose={onClose}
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
});
