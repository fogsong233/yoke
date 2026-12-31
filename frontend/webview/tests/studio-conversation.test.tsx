import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MessageTurn } from "../src/chat/MessageTurn";
import type { AgentInfo, Message } from "../src/state/useServer";
import { LiveViewport } from "../src/surface/LiveViewport";
import type { SurfaceTransport } from "../src/surface/transport";
import type { SurfaceInfo } from "../src/surface/types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps attribution, queue, quote and agent inspection actions in the compact transcript", () => {
  const agent: AgentInfo = {
    id: "lead",
    name: "Ada",
    model: "model",
    avatar: "avatars/Alice.jpg",
    color: "#8ab4f8",
    isDefault: true,
  };
  const actions = {
    openWorkspace: vi.fn(),
    requestMessage: vi.fn(),
    onLoadDetails: vi.fn(),
    onLoadSubagentEvents: vi.fn(),
    onCancelSubagent: vi.fn(),
    onCancelQueued: vi.fn(),
    openAgent: vi.fn(),
    quote: vi.fn(),
  };
  const prompt: Message = {
    id: "prompt",
    agentId: null,
    kind: "user",
    timestamp: 100,
    content: "Review the release.",
    status: "done",
  };
  const props = { agents: [agent], actions, modelLabel: (name: string) => name };
  const { container, rerender } = render(<MessageTurn {...props} message={prompt} />);
  expect(screen.getByText("You")).toBeTruthy();
  expect(container.querySelector("time")?.dateTime).toBe(new Date(prompt.timestamp).toISOString());
  fireEvent.click(screen.getByRole("button", { name: "Quote this message" }));
  expect(actions.quote).toHaveBeenCalledWith(prompt);

  rerender(
    <MessageTurn {...props} message={{ ...prompt, status: "queued", recipientId: agent.id }} />,
  );
  expect(screen.getByText("@Ada")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove from queue" }));
  expect(actions.onCancelQueued).toHaveBeenCalledWith(prompt.id);

  rerender(
    <MessageTurn
      {...props}
      message={{ ...prompt, kind: "agent", agentId: agent.id, content: "Ready." }}
    />,
  );
  const name = screen.getByRole("button", { name: "Ada" });
  expect(name.querySelector("svg, img, [data-glyph]")).toBeNull();
  expect(screen.getByTitle("model")).toBeTruthy();
  fireEvent.click(name);
  expect(actions.openAgent).toHaveBeenCalledWith(agent.id);
});

it("resizes a live frame without changing the stream, keyboard draft, or control lease", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:screen";
      static revokeObjectURL = vi.fn();
    },
  );
  const surface: SurfaceInfo = {
    id: "browser",
    kind: "browser",
    hostId: "host",
    title: "Browser",
    width: 1280,
    height: 800,
    controlMode: "human",
    available: true,
  };
  const controls = {
    takeOver: vi.fn(),
    handBack: vi.fn(),
    stop: vi.fn(),
    input: vi.fn(),
    snapshot: vi.fn(),
    close: vi.fn(),
  };
  const transport: SurfaceTransport = {
    watch: (_target, receive, options) => {
      receive({ type: "route", tier: "direct" });
      options?.onControl({
        mode: "human",
        ownedLeaseId: "lease",
        waitingForState: false,
        takeoverAllowed: false,
      });
      receive({
        type: "frame",
        meta: {
          surfaceId: surface.id,
          seq: 1,
          timestamp: 100,
          mime: "image/jpeg",
          width: 1280,
          height: 800,
          tier: "direct",
          bytes: 1,
        },
        bytes: new ArrayBuffer(1),
      });
      return controls;
    },
  };
  const { container } = render(
    <LiveViewport surface={surface} transport={transport} defaultOpen canControl />,
  );
  const footer = within(container.querySelector("footer")!);
  expect(footer.getByRole("button", { name: "Revoke control now" })).toBeTruthy();
  expect(footer.getByText("Direct")).toBeTruthy();
  fireEvent.click(footer.getByRole("button", { name: "Remote text" }));
  const draft = screen.getByRole<HTMLInputElement>("textbox", { name: "Remote text" });
  fireEvent.change(draft, { target: { value: "unfinished" } });
  const frame = container.querySelector<HTMLElement>(".live-viewport-canvas");
  const tools = footer.getByRole("button", { name: "Display tools" });
  fireEvent.click(tools);
  fireEvent.click(footer.getByRole("button", { name: "View at 1:1 actual size" }));
  await waitFor(() => expect(frame?.style.transform).toMatch(/^scale\(4\)/));
  expect(footer.getByText("100%")).toBeTruthy();
  fireEvent.click(tools);
  fireEvent.click(footer.getByRole("button", { name: "Click to fit to pane" }));
  await waitFor(() => expect(frame?.style.transform).toMatch(/^scale\(1\)/));
  expect(frame).toBe(container.querySelector(".live-viewport-canvas"));
  expect(screen.getByRole("textbox", { name: "Remote text" })).toBe(draft);
  expect(draft.value).toBe("unfinished");
  for (const method of Object.values(controls)) expect(method).not.toHaveBeenCalled();
  fireEvent.click(footer.getByRole("button", { name: "Revoke control now" }));
  expect(controls.stop).toHaveBeenCalledOnce();
});
