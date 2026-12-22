import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pluginState, webAppResponse, widget, widgetAction } from "agent-team-wire/protocol/plugin";
import {
  PluginApprovals,
  PluginContext,
  PluginProbes,
  PluginTriggers,
  PluginWidget,
  PluginWorkspace,
  ViewToggle,
} from "../src/plugin/PluginView";
import { useServer } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";

describe("native project plugins", () => {
  it("retains widget action replies independently for each workspace", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const hook = renderHook(useServer);
    try {
      const socket = FakeSocket.instances.at(-1)!;
      act(() => socket.open());
      const actionId = crypto.randomUUID();
      act(() => {
        socket.receive({ type: "widget_action_reply", workspaceId: "a", actionId, value: 1 });
        socket.receive({
          type: "widget_action_error",
          workspaceId: "b",
          actionId,
          message: "Failed",
        });
      });
      expect(hook.result.current.pluginActionReplies).toMatchObject({
        a: { actionId, value: 1 },
        b: { actionId, message: "Failed" },
      });
      act(() => socket.receive({ type: "workspace_deleted", workspaceId: "b" }));
      expect(Object.keys(hook.result.current.pluginActionReplies)).toEqual(["a"]);
    } finally {
      hook.unmount();
      vi.unstubAllGlobals();
    }
  });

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

  it("requests the bound web app and exposes the signed trigger controls", () => {
    const send = vi.fn<(request: unknown) => boolean>(() => true);
    const hash = "c".repeat(64);
    const state = pluginState.parse({
      type: "plugin_state",
      workspaceId: "board",
      summary: {
        hash,
        plugin: {
          id: "ops",
          version: "1",
          commands: [],
          views: [],
          probes: [],
          triggerStates: [
            {
              id: "check",
              type: "cron",
              enabled: true,
              running: 0,
              lastGate: { at: 1, dryRun: true, outcome: "skipped" },
            },
          ],
        },
      },
      approvals: [],
      view: {
        id: "web",
        hash,
        revision: 0,
        ui: { kind: "web_app", viewId: "dashboard", actions: [] },
      },
    });
    const mount = (webApp?: unknown) => (
      <PluginContext.Provider
        value={{ workspaceId: "board", send, webApp: webAppResponse.safeParse(webApp).data }}
      >
        <PluginWorkspace workspaceId="board" state={state} onChat={() => {}} />
        <PluginTriggers state={state} online send={send} />
      </PluginContext.Provider>
    );
    const { rerender } = render(mount());
    const request = { type: "plugin_web_app", workspaceId: "board", widgetId: "web", hash };
    expect(send).toHaveBeenCalledWith(request);
    const bundle = { entry: "index.html", assets: { "index.html": "PHA+aGk8L3A+" } };
    rerender(mount({ ...request, hash: "d".repeat(64), bundle }));
    expect(screen.queryByTitle("dashboard")).toBeNull();
    rerender(mount({ ...request, bundle }));
    const slot = screen.getByTitle("dashboard");
    expect(slot.getAttribute("sandbox")).toBe("allow-scripts");
    expect(slot.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(slot.getAttribute("src")).toMatch(/\/yoke-plugin\/frame\.html$/);
    const close = vi.fn();
    const post = vi
      .spyOn((slot as HTMLIFrameElement).contentWindow!, "postMessage")
      .mockImplementation(() => {});
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = { close };
        port2 = {};
      },
    );
    try {
      fireEvent.load(slot);
      expect(post).toHaveBeenCalledTimes(1);
      rerender(mount({ ...request, bundle }));
      expect(screen.getByTitle("dashboard")).toBe(slot);
      expect(close).not.toHaveBeenCalled();
    } finally {
      post.mockRestore();
      vi.unstubAllGlobals();
    }
    fireEvent.click(screen.getByText("Triggers (1)"));
    fireEvent.click(screen.getByRole("button", { name: "Test gate" }));
    expect(send).toHaveBeenCalledWith({
      type: "plugin_trigger",
      workspaceId: "board",
      hash,
      triggerId: "check",
      operation: "test",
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
    const { rerender } = render(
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
    for (const decision of ["approved", "rejected"] as const) {
      rerender(
        <PluginApprovals
          state={{ ...state, approvals: [{ ...state.approvals[0], state: decision }] }}
          online
          send={send}
        />,
      );
      expect(screen.queryByText(/Plugin (approval|change)/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    }
  });
});
