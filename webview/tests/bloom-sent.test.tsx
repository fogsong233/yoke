import { useCallback, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "./renderExpressive";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { FloatingButton } from "../src/ui/FloatingButton";
import type { SentPull } from "../src/ui/navigation/pull";
import { useDrawerSwipe } from "../src/ui/navigation/useDrawerSwipe";
import { SentMessages } from "../src/ui/navigation/SentMessages";
import { dismissSent, sentDestination, trimLanding } from "../src/ui/navigation/landing";
import type { Message, Workspace } from "../src/state/useServer";
import desktopStyles from "../src/themes/bloom/desktop.css?raw";
import styles from "../src/themes/bloom/sent.css?raw";

const mine = (id: string, content: string): Message => ({
  id,
  kind: "user",
  agentId: null,
  content,
  timestamp: 1000,
  status: "done",
});
const workspace: Workspace = {
  id: "w",
  name: "Design",
  project: "Sample",
  hostId: "local",
  cwd: "/example",
  agents: [],
  createdAt: 0,
  messages: [
    mine("top", "Original question"),
    { ...mine("a", "Agent reply"), kind: "agent", agentId: "a" },
    {
      ...mine("b", "Delegated request"),
      from: { role: "lead", workspaceId: "lead", name: "Lead" },
    },
    { ...mine("c", "System message"), kind: "system" },
    {
      ...mine("middle", "What about the keyboard?"),
      forwardRef: { messageId: "a", fromAgent: "Alice", fromAvatar: "A", preview: "Previous note" },
    },
    { ...mine("last", ""), images: [{ name: "sample.png", url: "/sample.png" }] },
  ],
};
const drawer = vi.fn(),
  jump = vi.fn(),
  earlier = vi.fn();
function Harness({
  desktop = false,
  ws = workspace,
  enabled = true,
  connected = true,
}: {
  desktop?: boolean;
  ws?: Workspace;
  enabled?: boolean;
  connected?: boolean;
}) {
  const app = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState<SentPull>();
  const handleSwipe = useCallback(
    (open: boolean, point?: SentPull) => setPull(open ? point : undefined),
    [],
  );
  useDrawerSwipe(app, enabled, drawer, handleSwipe, undefined, desktop);
  return (
    <div ref={app}>
      <aside className="sidebar" />
      <div className="messages" ref={transcript}>
        <div className="message-agent">Answer</div>
        <pre>Code</pre>
        <table>
          <tbody>
            <tr>
              <td>Data</td>
            </tr>
          </tbody>
        </table>
        <a href="#test">Link</a>
        {ws.messages
          .filter((m) => m.kind === "user" && !m.from)
          .map((m) => (
            <div key={m.id} id={"msg-" + m.id} className="message-user">
              <div className="message-body">bubble {m.id}</div>
            </div>
          ))}
      </div>
      <textarea defaultValue="unsent draft" />
      <FloatingButton icon="edit" className="ui-write" aria-label="Write message" />
      {pull && (
        <SentMessages
          workspace={ws}
          pull={pull}
          transcript={transcript}
          connected={connected}
          onEarlier={earlier}
          onClose={() => setPull(undefined)}
          onJump={(id) => {
            jump(id);
          }}
          stopActions={<button>Stop Alice</button>}
        />
      )}
    </div>
  );
}
const point = (clientX: number, clientY = 100) => ({ clientX, clientY, identifier: 1 });
const start = (el: Element, x = 260) => fireEvent.touchStart(el, { touches: [point(x)] });
const move = (el: Element, x: number, y = 100) =>
  fireEvent.touchMove(el, { touches: [point(x, y)] });
const end = (el: Element) => fireEvent.touchEnd(el, { touches: [] });
const swipe = (el: Element) => {
  start(el);
  move(el, 50);
  end(el);
};
function mount(ws = workspace) {
  const result = render(<Harness ws={ws} />);
  const answer = screen.getByText("Answer");
  Object.defineProperty(answer.parentElement, "clientWidth", { value: 360 });
  Object.defineProperty(result.container.querySelector(".sidebar"), "offsetWidth", { value: 320 });
  return { ...result, answer, app: result.container.firstElementChild! as HTMLElement };
}
const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  if (original) Object.defineProperty(Element.prototype, "animate", original);
  else Reflect.deleteProperty(Element.prototype, "animate");
});

it("resists pulling the transcript, anchors my bubbles and opens a chronological list without touching the draft", () => {
  vi.useFakeTimers();
  const { answer, app } = mount();
  const surface = answer.parentElement!;
  start(answer);
  move(answer, 220);
  const x = Number.parseFloat(surface.style.getPropertyValue("--sent-x"));
  expect(x).toBeGreaterThan(0);
  expect(x).toBeLessThan(40);
  expect(Number(surface.style.getPropertyValue("--sent-phase"))).toBeCloseTo(40 / 86.4);
  move(answer, 70);
  expect(surface.style.getPropertyValue("--sent-phase")).not.toBe("1");
  vi.advanceTimersToNextFrame();
  expect(surface.style.getPropertyValue("--sent-phase")).toBe("1");
  expect(Number.parseFloat(surface.style.getPropertyValue("--sent-x"))).toBeLessThan(65);
  expect(app.dataset.sentDrag).toBe("open");
  expect(app.hasAttribute("data-dragging")).toBe(false);
  end(answer);
  expect(app.dataset.sentDrag).toBeUndefined();
  expect(drawer).not.toHaveBeenCalled();
  const view = screen.getByRole("region", { name: "My messages" });
  expect(
    Array.from(view.querySelectorAll(".sent-card"), (c) => c.getAttribute("data-sent-id")),
  ).toEqual(["top", "middle", "last"]);
  expect(view.textContent).not.toMatch(/Delegated request|Agent reply|System message|unsent draft/);
  expect(within(view).getByText("Stop Alice").closest(".sent-search")).toBeTruthy();
  expect(view.querySelector(".sent-heading .ui-interrupts")).toBeNull();
  expect(view.querySelector(".sent-image img")?.getAttribute("src")).toBe("/sample.png");
  const card = within(view).getByText("Original question");
  fireEvent.click(card, { detail: 1 });
  expect(jump).not.toHaveBeenCalled();
  fireEvent.click(card);
  expect(jump).toHaveBeenCalledWith("top");
  start(card, 60);
  move(card, 300);
  expect(app.dataset.sentDrag).toBe("back");
  end(card);
  expect(screen.queryByRole("region")).toBeNull();
  expect(app.querySelector("textarea")?.value).toBe("unsent draft");
  expect(drawer).not.toHaveBeenCalled();
  expect(styles).toContain(".message-handoff");
  expect(styles).toMatch(
    /\.message-user:not\(\.message-handoff\)\s+\.message-body\s*\{[^}]*border-bottom-right-radius: calc/,
  );
  expect(styles).toMatch(/\.user-author\s*\{[^}]*opacity: calc\(1 - var\(--sent-phase\)/);
  expect(styles).not.toMatch(/\.message-user[^{}]*\{[^}]*translate:/);
});

it("leaves code, links, selection, scrolling, multi-touch, system edges, cancellation and right swipes alone", () => {
  const { app, answer, rerender } = mount();
  for (const label of ["Code", "Data", "Link"]) swipe(screen.getByText(label));
  for (const [x, y] of [
    [242, 100],
    [180, 190],
  ]) {
    start(answer);
    move(answer, x, y);
    end(answer);
  }
  start(answer, innerWidth - 3);
  move(answer, 80);
  end(answer);
  start(answer);
  move(answer, 42);
  fireEvent.touchCancel(answer);
  end(answer);
  start(answer);
  move(answer, 90);
  fireEvent.touchMove(answer, { touches: [point(70), point(80)] });
  end(answer);
  const dialog = document.createElement("div");
  dialog.className = "dialog-overlay";
  app.append(dialog);
  swipe(answer);
  dialog.remove();
  const selection = window.getSelection()!;
  selection.selectAllChildren(answer);
  swipe(answer);
  selection.removeAllRanges();
  expect(app.hasAttribute("data-sent-drag")).toBe(false);
  expect(screen.queryByRole("region")).toBeNull();
  start(answer, 60);
  move(answer, 255);
  end(answer);
  expect(drawer).toHaveBeenCalledExactlyOnceWith(true);
  rerender(<Harness enabled={false} />);
  swipe(answer);
  expect(screen.queryByRole("region")).toBeNull();
});

it("extracts visible cards in place, flies others from the correct corners and animates filtering", () => {
  const frames = new Map<string, Keyframe[]>();
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: function (this: HTMLElement, keys: Keyframe[]) {
      if (this.dataset.sentId) frames.set(this.dataset.sentId, keys);
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(".messages,.sent-list")) return new DOMRect(0, 60, 360, 550);
    if (this.matches(".message-body")) {
      const y =
        this.parentElement!.id === "msg-top"
          ? -120
          : this.parentElement!.id === "msg-middle"
            ? 180
            : 800;
      return new DOMRect(80, y, 260, 80);
    }
    return new DOMRect(16, 160, 328, 120);
  });
  const { answer } = mount();
  swipe(answer);
  expect(frames.get("middle")?.[0].transform).toContain("translate(64px,20px)");
  expect(frames.get("top")?.[0].transform).toMatch(/translate\(-[^,]+,-/);
  expect(frames.get("last")?.[0].transform).toMatch(/translate\(-[^,]+,\d/);
  const list = screen.getByRole("region");
  const back = screen.getByLabelText("Back to conversation");
  expect(document.activeElement).toBe(back);
  const scroller = list.querySelector(".sent-list")!;
  scroller.scrollTop = 56;
  fireEvent.click(screen.getByLabelText("Search my messages"));
  const field = screen.getByLabelText("Filter my messages");
  expect(document.activeElement).toBe(field);
  expect(screen.getByRole("searchbox")).toBe(field);
  expect(field.getAttribute("type")).toBe("text");
  expect(field.getAttribute("inputmode")).toBe("search");
  frames.clear();
  fireEvent.change(field, { target: { value: "KEYboard" } });
  expect(list.querySelectorAll(".sent-card")).toHaveLength(1);
  expect(list.querySelector("mark")?.textContent).toBe("keyboard");
  expect(frames.has("middle")).toBe(true);
  fireEvent.change(field, { target: { value: "previous" } });
  expect(list.querySelector(".sent-quote mark")?.textContent).toBe("Previous");
  fireEvent.change(field, { target: { value: ".png" } });
  expect(list.querySelector(".sent-image mark")).toBeTruthy();
  fireEvent.change(field, { target: { value: "Agent reply" } });
  expect(list.querySelectorAll(".sent-card")).toHaveLength(0);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(list.querySelectorAll(".sent-card")).toHaveLength(3);
  expect(scroller.scrollTop).toBe(56);
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("region")).toBeNull();
});

it("keeps a circular search action above the scrolling list, loads earlier matches and respects reduced motion", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
  const animate = vi.fn();
  Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true });
  const ws = { ...workspace, hasMore: true };
  const { answer, rerender, container } = mount(ws);
  swipe(answer);
  expect(container.querySelectorAll(".ui-fab")).toHaveLength(2);
  expect(styles).toMatch(/\.sent-search \{[^}]*pointer-events: none/);
  expect(styles).toMatch(/\.ui-fab:is\([^)]+\) \{[^}]*border-radius: 50%/);
  expect(styles).toContain("padding: 4px var(--sent-right) var(--fab-space)");
  fireEvent.click(screen.getByLabelText("Search my messages"));
  const field = screen.getByLabelText("Filter my messages");
  fireEvent.change(field, { target: { value: "earlier note" } });
  expect(screen.queryByText("Load earlier messages")).toBeNull();
  const list = container.querySelector(".sent-list")!;
  start(list);
  move(list, 260, 143);
  end(list);
  expect(earlier).toHaveBeenCalledOnce();
  rerender(<Harness ws={{ ...ws, loadingOlder: true }} />);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  fireEvent.wheel(list, { deltaY: -60 });
  expect(earlier).toHaveBeenCalledOnce();
  rerender(
    <Harness
      ws={{ ...workspace, messages: [mine("older", "Earlier note"), ...workspace.messages] }}
    />,
  );
  expect(container.querySelector<HTMLElement>(".sent-card")?.dataset.sentId).toBe("older");
  expect(screen.queryByText("Load earlier messages")).toBeNull();
  expect(animate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Earlier note", { exact: false, selector: "mark" }));
  expect(jump).toHaveBeenCalledWith("older");
  fireEvent.click(screen.getByLabelText("Close search"));
  expect(document.activeElement).toBe(screen.getByLabelText("Back to conversation"));
  expect((field as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByLabelText("Back to conversation"));
  expect(screen.queryByRole("region")).toBeNull();
});

it("settles the list from the release position once and disables taps until dismissal", () => {
  const { answer } = mount();
  swipe(answer);
  const view = screen.getByRole("region");
  view.style.translate = "58px 0";
  const animation = { onfinish: null as (() => void) | null };
  const animate = vi.fn(() => animation);
  Object.defineProperty(view, "animate", { value: animate });
  const close = vi.fn();
  dismissSent(view, close);
  dismissSent(view, close);
  expect(animate).toHaveBeenCalledOnce();
  expect(animate).toHaveBeenCalledWith(
    [
      { translate: "58px 0", opacity: 1 },
      { translate: "55% 0", opacity: 0 },
    ],
    expect.anything(),
  );
  expect(view.inert).toBe(true);
  expect(close).not.toHaveBeenCalled();
  animation.onfinish?.();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ["top", 100, 0],
  ["middle", 380, 144],
  ["last", 560, 328],
] as const)("aligns the card nearest the finger (%s) instead of the center", (_, y, offset) => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(".messages,.sent-list")) return new DOMRect(0, 60, 360, 540);
    const key = this.parentElement?.id || this.getAttribute("data-sent-id") || "";
    const i = key.endsWith("top") ? 0 : key.endsWith("middle") ? 1 : 2;
    if (this.matches(".message-body")) return new DOMRect(40, [100, 360, 555][i], 280, 80);
    return new DOMRect(16, [100, 504, 800][i], 328, 120);
  });
  const { answer, container } = mount();
  fireEvent.touchStart(answer, { touches: [point(300, y)] });
  move(answer, 50, y);
  end(answer);
  const list = container.querySelector<HTMLElement>(".sent-list")!;
  expect(list.scrollTop).toBe(offset);
});

it("keeps a single low bubble fully reachable with a leading gap", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(".messages,.sent-list")) return new DOMRect(0, 60, 360, 540);
    return this.matches(".message-body")
      ? new DOMRect(40, 555, 280, 70)
      : new DOMRect(16, 64, 328, 120);
  });
  const { answer, container } = mount({ ...workspace, messages: [mine("last", "Only one")] });
  swipe(answer);
  const list = container.querySelector<HTMLElement>(".sent-list")!;
  expect(list.style.getPropertyValue("--sent-before")).toBe("408px");
  expect(list.scrollTop).toBe(0);
  fireEvent.click(screen.getByText("Only one"));
  expect(jump).toHaveBeenCalledWith("last");
});
it("prefetches once near the top, keeps the visible row and stops for an unchanged cursor or a disconnect", () => {
  const ws = { ...workspace, hasMore: true };
  const { answer, container, rerender } = mount(ws);
  swipe(answer);
  const list = container.querySelector<HTMLElement>(".sent-list")!;
  const row = list.querySelector(".sent-card")!;
  let offset = 30;
  Object.defineProperty(row, "offsetTop", { get: () => offset });
  list.scrollTop = 280;
  fireEvent.scroll(list);
  expect(earlier).not.toHaveBeenCalled();
  list.scrollTop = 110;
  fireEvent.scroll(list);
  list.scrollTop = 78;
  fireEvent.scroll(list);
  expect(earlier).toHaveBeenCalledOnce();
  rerender(<Harness ws={{ ...ws, loadingOlder: true }} />);
  offset += 125;
  const batch = { ...ws, messages: [mine("same-time", "Same timestamp"), ...workspace.messages] };
  rerender(<Harness ws={batch} />);
  expect(list.scrollTop).toBe(203);
  list.scrollTop = 40;
  fireEvent.scroll(list);
  fireEvent.wheel(list, { deltaY: -50 });
  expect(earlier).toHaveBeenCalledOnce();
  rerender(<Harness ws={batch} connected={false} />);
  fireEvent.wheel(list, { deltaY: -30 });
  expect(screen.getByRole("status").textContent).toMatch(/Reconnect/);
  expect(earlier).toHaveBeenCalledOnce();
});
it("fills a short list and stops when an older page adds no visible messages", () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(560);
  const ws = { ...workspace, hasMore: true };
  const { answer, rerender } = mount(ws);
  swipe(answer);
  expect(earlier).toHaveBeenCalledOnce();
  const older = { ...mine("older", "Earlier"), timestamp: 800 };
  const batch = { ...ws, messages: [older, ...workspace.messages] };
  rerender(<Harness ws={batch} />);
  expect(earlier).toHaveBeenCalledTimes(2);
  const other = { ...mine("even-older", "Other"), timestamp: 680, kind: "agent" as const };
  rerender(<Harness ws={{ ...ws, messages: [other, ...batch.messages] }} />);
  expect(earlier).toHaveBeenCalledTimes(2);
});

it("returns to the search FAB on blur without clearing the result being tapped", () => {
  const { answer } = mount();
  swipe(answer);
  const button = screen.getByLabelText<HTMLButtonElement>("Search my messages");
  const input = screen.getByLabelText<HTMLInputElement>("Filter my messages");
  const close = screen.getByLabelText("Close search");
  fireEvent.click(button);
  expect(document.activeElement).toBe(input);
  act(() => input.blur());
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  fireEvent.change(input, { target: { value: "keyboard" } });
  const card = screen.getByRole("region").querySelector(".sent-card")!;
  fireEvent.pointerDown(card);
  expect(button.disabled).toBe(false);
  expect(button.dataset.filtered).toBe("true");
  expect(screen.getByRole("region").querySelectorAll(".sent-card")).toHaveLength(1);
  fireEvent.click(card);
  expect(jump).toHaveBeenCalledWith("middle");
  fireEvent.click(button);
  expect(input.value).toBe("keyboard");
  act(() => close.focus());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(close);
  expect(input.value).toBe("");
  expect(button.dataset.filtered).toBe("false");
  expect(screen.getByRole("region").querySelectorAll(".sent-card")).toHaveLength(3);
  expect(document.activeElement).toBe(screen.getByLabelText("Back to conversation"));
});

it.each([
  [100, 305, 0],
  [810, 275, 535],
  [1980, 177, 1400],
])(
  "aligns a selected bubble at its card height within scroll limits (offset %i)",
  (offset, y, expected) => {
    const { answer, container } = mount();
    swipe(answer);
    const chat = container.querySelector<HTMLElement>(".messages")!;
    const bubble = container.querySelector("#msg-middle .message-body")!;
    const card = container.querySelector<HTMLElement>('[data-sent-id="middle"]')!;
    Object.defineProperties(chat, { clientHeight: { value: 600 }, scrollHeight: { value: 2000 } });
    chat.scrollTop = 1150;
    vi.spyOn(chat, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 70, 360, 600));
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(18, y, 324, 84));
    vi.spyOn(bubble, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(40, offset - chat.scrollTop, 300, 77),
    );
    const landing = sentDestination(chat, "middle", card);
    expect(landing?.bubble).toBe(bubble);
    expect(chat.scrollTop).toBe(expected);
    if (expected === 535) expect(bubble.getBoundingClientRect().top).toBe(y);
    expect(sentDestination(chat, "gone", card)).toBeUndefined();
  },
);

it("keeps the chosen card level during exit and corrects late layout movement before revealing the chat", () => {
  const { answer, container } = mount();
  swipe(answer);
  const view = screen.getByRole("region");
  const chat = container.querySelector<HTMLElement>(".messages")!;
  const bubble = container.querySelector<HTMLElement>("#msg-top .message-body")!;
  const card = container.querySelector<HTMLElement>('[data-sent-id="top"]')!;
  Object.defineProperties(chat, { clientHeight: { value: 600 }, scrollHeight: { value: 2100 } });
  let offset = 960;
  vi.spyOn(chat, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 70, 360, 600));
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(18, 325, 324, 84));
  vi.spyOn(bubble, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(71, offset - chat.scrollTop, 277, 75),
  );
  const closing = { onfinish: null as (() => void) | null };
  const animate = vi.fn(() => closing);
  const slide = vi.fn();
  Object.defineProperty(view, "animate", { value: animate });
  Object.defineProperty(card, "animate", { value: slide });
  const close = vi.fn();
  dismissSent(view, close, sentDestination(chat, "top", card));
  expect(view.dataset.leaving).toBe("jump");
  expect(animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], expect.anything());
  expect(slide).toHaveBeenCalledWith(
    [
      expect.objectContaining({ transform: "translate(0px,0px)" }),
      expect.objectContaining({ transform: "translate(53px,0px)" }),
    ],
    expect.anything(),
  );
  expect(close).not.toHaveBeenCalled();
  expect(bubble.getBoundingClientRect().top).toBe(325);
  offset += 62;
  closing.onfinish?.();
  expect(bubble.getBoundingClientRect().top).toBe(325);
  expect(close).toHaveBeenCalledOnce();
});

it("opens only from a desktop user's bubble and gathers cards vertically around the exact row", () => {
  const frames = new Map<string, Keyframe[]>();
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: function (this: HTMLElement, keys: Keyframe[]) {
      if (this.dataset.sentId) frames.set(this.dataset.sentId, keys);
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(".messages,.sent-list")) return new DOMRect(304, 70, 640, 620);
    if (this.matches(".message-body")) {
      const y =
        this.parentElement!.id === "msg-top"
          ? -120
          : this.parentElement!.id === "msg-middle"
            ? 270
            : 900;
      return new DOMRect(480, y, 320, 74);
    }
    return new DOMRect(504, 302, 300, 87);
  });
  const { container } = render(<Harness desktop />);
  const bubble = screen.getByText("bubble middle");
  const root = container.firstElementChild!;
  const pointer = {
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    clientX: 750,
    clientY: 287,
    button: 0,
    buttons: 1,
  };
  const drag = (target: Element, x = 560, y = 287) => {
    fireEvent.pointerDown(target, pointer);
    fireEvent.pointerMove(target, { ...pointer, clientX: x, clientY: y });
    fireEvent.pointerUp(target, { ...pointer, clientX: x, clientY: y, buttons: 0 });
    expect(root.hasAttribute("data-sent-drag")).toBe(false);
  };
  for (const tag of ["a", "button", "input", "summary", "pre", "code", "img", "table"]) {
    const el = document.createElement(tag);
    bubble.append(el);
    drag(el);
    el.remove();
  }
  bubble.parentElement!.classList.add("message-handoff");
  drag(bubble);
  bubble.parentElement!.classList.remove("message-handoff");
  drag(screen.getByText("Answer"));
  drag(bubble, 920);
  drag(bubble, 731, 459);
  drag(bubble, 732);
  const overlay = document.createElement("div");
  overlay.className = "dialog-overlay";
  root.append(overlay);
  drag(bubble);
  overlay.remove();
  const selection = window.getSelection()!;
  selection.selectAllChildren(bubble);
  drag(bubble);
  selection.removeAllRanges();
  for (const cancel of [
    () => fireEvent.pointerCancel(bubble, pointer),
    () => fireEvent.contextMenu(bubble),
    () => fireEvent.scroll(root.querySelector(".messages")!),
    () => fireEvent.keyDown(bubble, { key: "Escape" }),
    () => fireEvent.blur(window),
    () => fireEvent.pointerDown(bubble, { ...pointer, pointerId: 2, isPrimary: false }),
  ]) {
    fireEvent.pointerDown(bubble, pointer);
    fireEvent.pointerMove(bubble, { ...pointer, clientX: 590 });
    expect(root.getAttribute("data-sent-drag")).toBe("open");
    cancel();
    fireEvent.pointerUp(bubble, { ...pointer, buttons: 0 });
    expect(root.hasAttribute("data-sent-drag")).toBe(false);
  }
  expect(screen.queryByRole("region")).toBeNull();
  expect(drawer).not.toHaveBeenCalled();
  drag(bubble);
  const list = screen.getByRole("region").querySelector(".sent-list")!;
  expect(list.scrollTop).toBe(32);
  expect(frames.get("middle")?.[0].transform).toContain("translate(-24px,-32px)");
  expect(frames.get("top")?.[0].transform).toMatch(/translate\(0px,-/);
  expect(frames.get("last")?.[0].transform).toMatch(/translate\(0px,\d/);
});

it.each([
  ["first", 100, 305, 205, 0],
  ["last", 1980, 177, 0, 403],
] as const)(
  "keeps the %s desktop message aligned until the temporary space scrolls away",
  (_, offset, y, before, after) => {
    const { container } = render(<Harness desktop />);
    const chat = container.querySelector<HTMLElement>(".messages")!;
    const bubble = container.querySelector("#msg-middle .message-body")!;
    const card = document.createElement("button");
    const gap = (side: string) => parseFloat(chat.style.getPropertyValue("--landing-" + side)) || 0;
    Object.defineProperties(chat, {
      clientHeight: { value: 600 },
      scrollHeight: { get: () => 2000 + gap("before") + gap("after") },
    });
    chat.scrollTop = 1111;
    vi.spyOn(chat, "getBoundingClientRect").mockReturnValue(new DOMRect(310, 70, 700, 600));
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(530, y, 430, 76));
    vi.spyOn(bubble, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(600, offset - chat.scrollTop + gap("before"), 360, 70),
    );
    const landing = sentDestination(chat, "middle", card, true)!;
    expect(gap("before")).toBe(before);
    expect(gap("after")).toBe(after);
    landing.align();
    expect(bubble.getBoundingClientRect().top).toBe(y);
    trimLanding(chat);
    expect(bubble.getBoundingClientRect().top).toBe(y);
    chat.scrollTop = 920;
    const top = bubble.getBoundingClientRect().top;
    trimLanding(chat);
    expect(gap("before") + gap("after")).toBe(0);
    expect(bubble.getBoundingClientRect().top).toBe(top);
  },
);

it("contains desktop search, animation and composer inside the middle column", () => {
  expect(desktopStyles).toContain("@media (width > 768px) and (height > 500px)");
  expect(desktopStyles).toContain(':root[data-theme="bloom"]');
  expect(desktopStyles).toMatch(/\.main-panel \{[^}]*position: relative;[^}]*overflow: hidden;/);
  expect(desktopStyles).toMatch(/\.sidebar\[hidden\] \{[^}]*display: none/);
  expect(desktopStyles).toMatch(/\.side-rail \.rail-btn \{[^}]*width: 38px/);
  expect(desktopStyles).toMatch(/\.sent-search \{[^}]*max-width: 720px/);
  expect(desktopStyles).toContain("flex-basis: var(--landing-after, 0px)");
});

it("curves the desktop toolbar around the corner while keeping the icons upright and respecting reduced motion", () => {
  expect(desktopStyles).toMatch(
    /@property --bloom-rail-turn \{[^}]*initial-value: 0deg;[^}]*inherits: true/,
  );
  expect(desktopStyles).toMatch(/\.side-panel ~ \.side-rail \{\s*--bloom-rail-turn: 90deg/);
  expect(desktopStyles).toMatch(
    /\.side-rail \{[^}]*position: absolute;[^}]*flex-direction: row;[^}]*cos\(var\(--bloom-rail-turn\)\)[^}]*sin\(var\(--bloom-rail-turn\)\)[^}]*rotate\(var\(--bloom-rail-turn\)\)/,
  );
  expect(desktopStyles).toMatch(
    /\.side-rail \.rail-btn \{[^}]*rotate: calc\(-1 \* var\(--bloom-rail-turn\)\)/,
  );
  expect(desktopStyles).toMatch(
    /@media \(prefers-reduced-motion: no-preference\) \{\s*transition: --bloom-rail-turn/,
  );
  expect(desktopStyles).toContain("&:has(.sent-view) .side-rail");
  expect(desktopStyles).toMatch(/&:has\(> \.side-panel\) \{\s*padding-right: 44px/);
});

it("keeps workspace and file actions reachable in short or narrow desktop panes", () => {
  expect(desktopStyles).toMatch(
    /section\.drawer-usage \{[^}]*max-height: 46%;[^}]*overflow-y: auto/,
  );
  expect(desktopStyles).toMatch(/\.usage-scroll \{[^}]*max-height: none;[^}]*overflow: visible/);
  expect(desktopStyles).toMatch(/\.fp-bar \{[^}]*flex-wrap: wrap/);
});
