import "./loadThemes";
import { mockOutbox } from "./ack-store";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent, cleanup } from "@testing-library/react";
import { startAppearance, updateAppearance } from "../src/appearance";
import { App } from "../src/App";
import bloomCss from "../src/themes/bloom/styles.css?raw";
import type { AgentInfo, Message } from "../src/state/useServer";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(frame: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  }
}

const busyAgent: AgentInfo = {
  id: "a1",
  name: "Alice",
  model: "claude-opus-5-5",
  avatar: "🤖",
  color: "#888",
  isDefault: true,
  busy: true,
  state: "working",
};

const idleAgent: AgentInfo = {
  ...busyAgent,
  busy: false,
  state: "idle",
};

const liveReply: Message = {
  id: "m1",
  kind: "agent",
  agentId: "a1",
  content: "Working...",
  timestamp: 2000,
  status: "streaming",
  events: [],
};

function boot(agents: AgentInfo[], sendAck = false) {
  render(<App />);
  const sock = FakeSocket.instances.at(-1)!;
  act(() => sock.open());
  sock.receive({
    type: "init",
    workspaces: [
      {
        id: "w1",
        name: "Demo",
        project: "Demo",
        hostId: "local",
        cwd: "/tmp",
        agents,
        messages: [],
        createdAt: 1,
      },
    ],
    config: {
      presets: [],
      models: [],
      commands: [],
      hosts: {},
      capabilities: { sendAck },
    },
    hosts: [],
  });
  sock.receive({
    type: "workspace_messages",
    workspaceId: "w1",
    messages: [liveReply],
    hasMore: false,
    before: null,
  });
  return sock;
}

function bloomPhone() {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("768px") || query.includes("reduce"),
    }),
  );
  const stop = startAppearance();
  updateAppearance({ theme: "bloom" });
  return () => {
    act(() => updateAppearance({ theme: "one-dark" }));
    stop();
  };
}

describe("busy-time default steer and secondary Queue UI", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    Element.prototype.scrollIntoView = vi.fn();
    const memory = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memory.set(k, v);
      },
      removeItem: (k: string) => {
        memory.delete(k);
      },
      clear: () => memory.clear(),
    });
    vi.stubGlobal("WebSocket", FakeSocket);
    startAppearance();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("Classic composer defaults to Steer on busy agent and provides secondary Queue button", async () => {
    updateAppearance({ theme: "one-dark" });
    const sock = boot([busyAgent]);

    const input = document.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
    const primary = document.querySelector<HTMLButtonElement>(".btn-primary-slot")!;
    const queue = document.querySelector<HTMLButtonElement>(".btn-queue-slot")!;
    expect(primary.getAttribute("aria-label")).toBe("Steer");
    expect(primary.textContent).toContain("Steer");
    expect(queue.getAttribute("aria-label")).toBe("Queue");
    expect(queue.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "interrupt and switch" } });
    expect(primary.disabled).toBe(false);
    expect(queue.disabled).toBe(false);

    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(sock.frames().filter((f) => f.type === "send_message")).toEqual([
      { type: "send_message", workspaceId: "w1", content: "interrupt and switch" },
    ]);
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "run after this turn" } });
    fireEvent.click(queue);
    await act(async () => {});
    expect(sock.frames().filter((f) => f.type === "send_message")[1]).toEqual({
      type: "send_message",
      workspaceId: "w1",
      content: "run after this turn",
      delivery: "queue",
    });
    expect(input.value).toBe("");
  });

  it("Classic composer hides Queue button when target agent is idle", () => {
    updateAppearance({ theme: "one-dark" });
    boot([idleAgent]);
    expect(document.querySelector(".btn-queue-slot")).toBeNull();
    expect(document.querySelector(".btn-primary-slot")?.getAttribute("aria-label")).toBe("Send");
  });

  it("Bloom mobile composer hides Queue while collapsed and supports Steer + Queue + send_ack when open", async () => {
    const restoreBloom = bloomPhone();
    const db = mockOutbox();
    try {
      const sock = boot([busyAgent], true);

      // Collapsed floating state on narrow phone screen: Queue stays out of the floating pills.
      expect(document.querySelector(".btn-queue-slot")).toBeNull();
      fireEvent.click(document.querySelector(".ui-write")!);

      const input = document.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
      const primary = document.querySelector<HTMLButtonElement>(".btn-primary-slot")!;
      const queue = document.querySelector<HTMLButtonElement>(".btn-queue-slot")!;
      expect(primary.getAttribute("aria-label")).toBe("Steer");
      expect(queue.getAttribute("aria-label")).toBe("Queue");

      // Queue sends delivery:"queue" with its own clientId.
      fireEvent.change(input, { target: { value: "same text" } });
      await vi.waitFor(() => expect(queue.disabled).toBe(false));
      fireEvent.click(queue);
      const sentFrames = () => sock.frames().filter((f) => f.type === "send_message");
      await vi.waitFor(() => expect(sentFrames()).toHaveLength(1));
      expect(sentFrames()[0]).toMatchObject({
        workspaceId: "w1",
        content: "same text",
        delivery: "queue",
      });
      const queueClientId = sentFrames()[0].clientId as string;
      expect(queueClientId).toBeTruthy();
      sock.receive({ type: "send_ack", workspaceId: "w1", clientId: queueClientId, ok: true });
      await vi.waitFor(() => expect(input.value).toBe(""));

      // Re-open composer and send the same text as default Steer: distinct clientId, no delivery:"queue".
      fireEvent.click(document.querySelector(".ui-write")!);
      fireEvent.change(input, { target: { value: "same text" } });
      fireEvent.click(primary);
      await vi.waitFor(() => expect(sentFrames()).toHaveLength(2));
      expect(sentFrames()[1].content).toBe("same text");
      expect(sentFrames()[1].delivery).toBeUndefined();
      expect(sentFrames()[1].clientId).not.toBe(queueClientId);
      sock.receive({
        type: "send_ack",
        workspaceId: "w1",
        clientId: sentFrames()[1].clientId,
        ok: true,
      });
      await vi.waitFor(() => expect(input.value).toBe(""));
    } finally {
      db.close();
      restoreBloom();
    }
  });

  it("Bloom narrow-screen (<= 440px) member-focused composer defines a 4-column grid with Queue spanning rows 1..3", async () => {
    expect(bloomCss).toMatch(
      /@media \(max-width:\s*440px\)\s*\{[\s\S]*?\.input-row:has\(\.ui-auto-mention\)\s*\{[\s\S]*?\.btn-attach,\s*\.btn-queue-slot,\s*\.btn-primary-slot\s*\{[^}]*grid-row:\s*1 \/ 3;/,
    );
    expect(bloomCss).toMatch(
      /@media \(max-width:\s*440px\)\s*\{[\s\S]*?\.input-row:has\(\.ui-auto-mention\):has\(\.btn-queue-slot\)\s*\{[^}]*grid-template-columns:\s*auto minmax\(0,\s*1fr\) auto auto;/,
    );

    const restoreBloom = bloomPhone();
    try {
      const bob: AgentInfo = {
        id: "a2",
        name: "Bob",
        model: "claude-opus-5-5",
        avatar: "⚡",
        color: "#09f",
        isDefault: false,
        busy: true,
        state: "working",
      };
      const sock = boot([idleAgent, bob]);
      // Focus Bob via the agents header chip so .ui-auto-mention renders inside .input-row.
      fireEvent.click(document.querySelector(".agents-chip")!);
      const bobOption = [...document.querySelectorAll(".agent-popover button")].find((el) =>
        el.textContent?.includes("Bob"),
      )!;
      fireEvent.click(bobOption);
      fireEvent.click(document.querySelector(".ui-write")!);

      const row = document.querySelector(".input-row")!;
      expect(row.querySelector(".ui-auto-mention")?.textContent).toBe("@Bob");
      expect(row.querySelector(".btn-attach")).toBeTruthy();
      expect(row.querySelector(".btn-queue-slot")).toBeTruthy();
      expect(row.querySelector(".btn-primary-slot")).toBeTruthy();

      const input = row.querySelector<HTMLTextAreaElement>("textarea.chat-input")!;
      fireEvent.change(input, { target: { value: "queue for bob" } });
      fireEvent.click(row.querySelector(".btn-queue-slot")!);
      await act(async () => {});
      expect(sock.frames().filter((f) => f.type === "send_message")).toEqual([
        {
          type: "send_message",
          workspaceId: "w1",
          content: "@Bob queue for bob",
          delivery: "queue",
        },
      ]);
    } finally {
      restoreBloom();
    }
  });
});
