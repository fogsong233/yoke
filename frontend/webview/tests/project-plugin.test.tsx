import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pluginState, widget, widgetAction } from "agent-team-wire/protocol/plugin";
import {
  PluginApprovals,
  PluginContext,
  PluginProbes,
  PluginWidget,
  ViewToggle,
} from "../src/plugin/PluginView";

describe("native project plugins", () => {
  it("confirms an action and keeps its idempotency key for a repeat on the same revision", () => {
    const send = vi.fn<(request: unknown) => boolean>(() => true);
    const card = widget.parse({
      id: "page",
      hash: "a".repeat(64),
      revision: 2,
      ui: {
        kind: "ui",
        tree: { type: "button", id: "run", action: "run", label: "Run", confirm: "Run now?" },
      },
    });
    render(
      <PluginContext.Provider value={{ workspaceId: "cockpit", send }}>
        <PluginWidget widget={card} />
      </PluginContext.Provider>,
    );
    const click = () => {
      fireEvent.click(screen.getByRole("button", { name: "Run" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    };
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    click();
    click();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(widgetAction.parse(send.mock.calls[0][0])).toMatchObject({
      workspaceId: "cockpit",
      widgetId: "page",
      revision: 2,
      nodeId: "run",
      confirmed: true,
    });
  });

  it("renders a SHA-256 diff, health status and workspace mode controls", () => {
    const send = vi.fn<(request: unknown) => boolean>(() => true);
    const toggle = vi.fn();
    const hash = "f".repeat(64);
    const state = pluginState.parse({
      type: "plugin_state",
      workspaceId: "cockpit",
      summary: {
        plugin: {
          id: "test",
          version: "1",
          probes: [{ id: "web", status: "up" }],
          views: [],
          commands: [],
        },
      },
      approvals: [
        {
          kind: "plugin_approval",
          id: crypto.randomUUID(),
          hash,
          state: "pending",
          reasons: ["Scripts changed"],
          files: [{ path: "scripts/test.mjs", after: hash, diff: "+ ready" }],
          createdAt: 0,
        },
      ],
    });
    render(
      <>
        <ViewToggle chat={false} toggle={toggle} />
        <PluginProbes state={state} online send={send} />
        <PluginApprovals state={state} online send={send} />
      </>,
    );
    expect(screen.getAllByText(hash, { exact: false })).not.toHaveLength(0);
    expect(screen.getByText("scripts/test.mjs")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /web · up/ }));
    expect(send).toHaveBeenCalledWith({
      type: "plugin_state",
      workspaceId: "cockpit",
      probe: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ hash, decision: "approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(toggle).toHaveBeenCalledWith(true);
  });
});
