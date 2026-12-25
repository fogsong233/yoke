import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  pluginFetchReply,
  pluginState,
  webAppResponse,
  widget,
  widgetAction,
  widgetActionReply,
} from "agent-team-wire/protocol/plugin";
import {
  PluginApprovals,
  PluginContext,
  PluginProbes,
  PluginTriggers,
  PluginWidget,
  PluginWorkspace,
  type PluginReplyEvent,
} from "../src/plugin/PluginView";
import { readWebAppTheme } from "../src/plugin/WebAppView";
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

  it("renders plugin approval diffs and health status", () => {
    const send = vi.fn<(request: unknown) => boolean>(() => true);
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

  it("handles concurrent call and fetch RPCs without Host is busy, syncs v2 theme tokens, and renders runtime errors with reload", () => {
    const sent: unknown[] = [];
    const send = vi.fn<(request: unknown) => boolean>((req) => {
      sent.push(req);
      return true;
    });
    const listeners = new Set<(reply: PluginReplyEvent) => void>();
    const subscribeReply = (fn: (reply: PluginReplyEvent) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    };
    const emitReply = (event: PluginReplyEvent) => {
      for (const fn of listeners) fn(event);
    };

    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.setProperty("--bg-canvas", "#111113");
    document.documentElement.style.setProperty("--bg-surface", "#18181b");
    document.documentElement.style.setProperty("--bg-surface-2", "#202024");
    document.documentElement.style.setProperty("--text-primary", "#f0f0f2");
    document.documentElement.style.setProperty("--text-secondary", "#b0b0ba");
    document.documentElement.style.setProperty("--text-muted", "#8c8c98");
    document.documentElement.style.setProperty("--border-subtle", "#ffffff1a");
    document.documentElement.style.setProperty("--accent-solid", "#f4f4f5");
    document.documentElement.style.setProperty("--ok", "#5bb98c");
    document.documentElement.style.setProperty("--err", "#df7b7b");
    document.documentElement.style.setProperty("--warn", "#d4a656");

    const hash = "e".repeat(64);
    const state = pluginState.parse({
      type: "plugin_state",
      workspaceId: "market",
      summary: { hash, plugin: { id: "mkt", version: "1", commands: [], views: [], probes: [] } },
      approvals: [],
      view: {
        id: "view:nvda",
        hash,
        revision: 0,
        ui: {
          kind: "web_app",
          viewId: "nvda",
          actions: [{ id: "range" }, { id: "refresh" }],
          allowOrigins: ["https://api.example.test"],
        },
      },
    });
    const bundle = { entry: "index.html", assets: { "index.html": "PHA+b2s8L3A+" } };
    const webApp = webAppResponse.parse({
      type: "plugin_web_app",
      workspaceId: "market",
      widgetId: "view:nvda",
      hash,
      bundle,
    });

    const portMessages: string[] = [];
    let port1:
      | {
          onmessage?: (event: MessageEvent<string>) => void;
          postMessage: (d: string) => void;
          close: () => void;
        }
      | undefined;
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = {
          onmessage: undefined as ((event: MessageEvent<string>) => void) | undefined,
          postMessage: (data: string) => portMessages.push(data),
          close: vi.fn(),
        };
        port2 = {};
        constructor() {
          port1 = this.port1;
        }
      },
    );

    try {
      render(
        <PluginContext.Provider value={{ workspaceId: "market", send, webApp, subscribeReply }}>
          <PluginWorkspace workspaceId="market" state={state} />
        </PluginContext.Provider>,
      );

      const iframe = screen.getByTitle("nvda");
      expect(readWebAppTheme(iframe)).toMatchObject({
        mode: "dark",
        tokens: {
          background: "#111113",
          surface: "#18181b",
          surface2: "#202024",
          text: "#f0f0f2",
          secondary: "#b0b0ba",
          muted: "#8c8c98",
          accent: "#f4f4f5",
          ok: "#5bb98c",
          danger: "#df7b7b",
          warn: "#d4a656",
        },
      });

      const postSpy = vi
        .spyOn((iframe as HTMLIFrameElement).contentWindow!, "postMessage")
        .mockImplementation(() => {});
      fireEvent.load(iframe);
      expect(postSpy).toHaveBeenCalledTimes(1);

      // Handshake ready -> sends bundle + full v2 theme tokens
      act(() => {
        port1!.onmessage?.({ data: JSON.stringify({ type: "ready" }) } as MessageEvent<string>);
      });
      const initMsg = JSON.parse(portMessages[0]) as {
        theme: { tokens: { surface2: string; ok: string } };
      };
      expect(initMsg.theme.tokens.surface2).toBe("#202024");
      expect(initMsg.theme.tokens.ok).toBe("#5bb98c");

      // Fire 3 concurrent RPCs (2 calls + 1 fetch) without waiting for previous ones
      act(() => {
        port1!.onmessage?.({
          data: JSON.stringify({
            type: "rpc",
            id: 1,
            method: "call",
            args: ["range", { period: "1D" }],
          }),
        } as MessageEvent<string>);
        port1!.onmessage?.({
          data: JSON.stringify({ type: "rpc", id: 2, method: "call", args: ["refresh", null] }),
        } as MessageEvent<string>);
        port1!.onmessage?.({
          data: JSON.stringify({
            type: "rpc",
            id: 3,
            method: "fetch",
            args: ["https://api.example.test/quote", { method: "GET" }],
          }),
        } as MessageEvent<string>);
      });

      // None should fail with "Host is busy"
      expect(portMessages.some((m) => m.includes("Host is busy"))).toBe(false);
      expect(sent).toHaveLength(3);
      const [req1, req2, req3] = sent as Array<Record<string, unknown>>;
      expect(req1.type).toBe("widget_action");
      expect(req2.type).toBe("widget_action");
      expect(req3.type).toBe("plugin_fetch");
      expect(req1.actionId).not.toBe(req2.actionId);

      // Resolve out-of-order: fetch first, then call #2, then call #1
      act(() => {
        emitReply(
          pluginFetchReply.parse({
            type: "plugin_fetch_reply",
            workspaceId: "market",
            requestId: req3.requestId,
            response: {
              ok: true,
              status: 200,
              statusText: "OK",
              url: "https://api.example.test/quote",
              headers: { "content-type": "application/json" },
              body: '{"price":142.5}',
              encoding: "utf8",
            },
          }),
        );
        emitReply(
          widgetActionReply.parse({
            type: "widget_action_reply",
            workspaceId: "market",
            actionId: req2.actionId,
            value: { ok: true },
          }),
        );
        emitReply(
          widgetActionReply.parse({
            type: "widget_action_reply",
            workspaceId: "market",
            actionId: req1.actionId,
            value: { period: "1D" },
          }),
        );
      });

      const replies = portMessages.slice(1).map((m) => JSON.parse(m) as Record<string, unknown>);
      expect(replies).toEqual([
        {
          type: "reply",
          id: 3,
          value: {
            ok: true,
            status: 200,
            statusText: "OK",
            url: "https://api.example.test/quote",
            headers: { "content-type": "application/json" },
            body: '{"price":142.5}',
            encoding: "utf8",
          },
        },
        { type: "reply", id: 2, value: { ok: true } },
        { type: "reply", id: 1, value: { period: "1D" } },
      ]);

      // Runtime error surfaces clean alert banner with Reload & Dismiss
      act(() => {
        port1!.onmessage?.({
          data: JSON.stringify({ type: "runtime_error", message: "Chart canvas crashed" }),
        } as MessageEvent<string>);
      });
      expect(screen.getByRole("alert").textContent).toContain("Chart canvas crashed");
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      expect(screen.queryByRole("alert")).toBeNull();
      postSpy.mockRestore();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
