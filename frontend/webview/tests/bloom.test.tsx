import "./loadThemes";
import { BloomSprite, spriteFrames } from "../src/themes/bloom/Sprite";
import { paths, sample, transition, waitOrbit } from "../src/themes/bloom/spritePoses";
import spriteCss from "../src/themes/bloom/sprite.css?raw";
import { useEdgeStretch } from "../src/ui/stretch";
import { MessageItem, StepGroup, SubAgentItem } from "../src/chat/messages";
import { GitBar } from "../src/workspace/GitBar";
import { ModelMeter } from "../src/themes/bloom/ModelMeter";
import drawerCss from "../src/themes/bloom/drawer.css?raw";
import css from "../src/themes/bloom/styles.css?raw";
import palettes from "../src/themes/bloom/palettes.css?raw";
import theme from "../src/themes/bloom/theme.css?inline";
import { CodeBlock } from "../src/chat/markdown";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "./renderExpressive";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useDrawerSwipe } from "../src/ui/navigation/useDrawerSwipe";
import { LookSheet, SheetHandle } from "../src/ui/Sheet";
import { startAppearance, getAppearance, updateAppearance } from "../src/appearance";
import { PHONE } from "../src/viewport/viewport";
import { Appearance } from "../src/workspace/Appearance";

it("loads the full Bloom theme with desktop overrides last", () => {
  let previous = -1;
  for (const marker of [
    "[data-tone=",
    "Google Sans Flex",
    ".ap-agent-section + .ap-agent-section",
    ".fp-btn.fp-toggle.on",
    ".drawer-usage",
    "--bloom-rail-turn",
  ]) {
    const index = (palettes + theme).indexOf(marker);
    expect(index, marker).toBeGreaterThan(previous);
    previous = index;
  }
});

it("shares Bloom motion and code typography while keeping the phone drawer scoped", () => {
  expect(css).toContain("@media screen");
  expect(css).toContain("@media " + PHONE);
  expect(css).toContain(':root[data-theme="bloom"]');
  const reading = css.match(/pre,\s+\.message-content\.file-markdown[^{]+\{[^}]+\}/)?.[0];
  expect(reading).toContain("--font-mono: var(--reading-font)");
  expect(css).toMatch(/body \{[^}]*--font-mono: var\(--font-ui\)/);
  expect(css).not.toContain(".bloom-meter::before");
  expect(css).not.toMatch(/\.status-bar \{[^}]*max-width:/);
  expect(css).toContain(".bloom-usage strong::before");
  expect(reading).toContain(".diff-inner");
  expect(reading).toContain(".code-view-inner");
  expect(reading).toContain("font-family: var(--font-mono)");
  expect(reading).toContain("--font-size: var(--reading-size)");
  expect(css).toMatch(/prefers-reduced-motion: reduce[^]+?animation: none !important/);
  expect(css).toContain(".input-row:has(.chat-input:focus)");
  expect(css).toContain(".chat-input:placeholder-shown:not(:focus)");
  expect(css).toContain("width: var(--ctx, 0%)");
  expect(css).toContain(".ui-idle .input-row .ui-write");
  expect(css).toContain("clip-path: inset(0 0 0 calc(100% - 56px) round 28px)");
  expect(css).toMatch(
    /\.input-row \.ui-write \{[^}]*width: 56px;[^}]*height: 56px;[^}]*border-radius: 50%/,
  );
  expect(css).toMatch(/\.input-row \.btn-abort \{[^}]*width: 44px;[^}]*height: 44px;/);
  expect(css).toMatch(/\.input-row button \{[^}]*border-radius: 50%;[^}]*align-self: center;/);
  expect(css).toContain("animation: bloom-split");
  expect(css).toContain(".messages:has(> .ui-clearance)");
  const idle = css.match(/\.input-area\.ui-idle \{[^}]*\}/)?.[0];
  expect(idle).toContain("height: var(--fab-space)");
  expect(idle).toContain("margin: 0;");
  expect(idle).toContain(
    "padding: 8px calc(16px + env(safe-area-inset-right, 0px)) var(--fab-bottom) 16px;",
  );
  expect(idle).toContain("pointer-events: none");
  expect(css).toMatch(
    /\.step-tools \.event-chip,\s*\.event-row \.event-chip \{[^}]*overflow: visible;[^}]*white-space: normal;[^}]*border-radius: 0/,
  );
  expect(css).toMatch(/\.ui-idle \.input-row \.btn-abort \{[^}]*pointer-events: auto/);
  expect(css).toMatch(/\.btn-abort-others [^]+?\.btn-text \{\s+display: inline/);
  expect(drawerCss).toMatch(/\[data-dragging\] \.sidebar \{[^}]*will-change: transform/);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("floats Bloom controls over scrollable history and reserves space only after its last message", () => {
  const idle = css.match(/\.input-area\.ui-idle \{[^}]*\}/)?.[0];
  expect(idle).toContain("position: absolute;");
  expect(idle).toContain("inset: auto 0 0;");
  expect(idle).toContain("background: transparent;");
  expect(idle).toContain("pointer-events: none;");
  expect(css).toMatch(/\.messages > \.ui-clearance \{[^}]*flex: 0 0 var\(--fab-space\);/);
  expect(css).toMatch(
    /\.messages:has\(> \.ui-clearance\) \{[^}]*scroll-padding-bottom: var\(--fab-space\)/,
  );
  expect(css).toMatch(/\.ui-idle \.input-row \.ui-write \{[^}]*pointer-events: auto;/);
});

it("shares Bloom colors, mode and typography between settings, the quick sheet and browser tabs", async () => {
  const root = document.documentElement;
  let stored = JSON.stringify({ theme: "bloom", tone: 7, night: "yes" });
  let reduced = false;
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem: (_: string, s: string) => (stored = s),
  });
  vi.stubGlobal("matchMedia", (q: string) =>
    Object.assign(new EventTarget(), { matches: q === PHONE || reduced }),
  );
  const animate =
    vi.fn<(frames: { clipPath: string[] }, options: KeyframeAnimationOptions) => void>();
  const transition = vi.fn((fn: () => void) => {
    fn();
    return { ready: Promise.resolve() };
  });
  const stop = startAppearance();
  const close = vi.fn();
  try {
    const settings = render(<Appearance />);
    expect(root.dataset).toMatchObject({ theme: "bloom", tone: "0", night: "0" });
    expect(root.style.getPropertyValue("--reading-size")).toBe("13px");
    expect(root.style.getPropertyValue("--font-ui")).toContain("Google Sans Flex");
    expect(root.style.getPropertyValue("--bloom-prose")).toBe("");
    Object.defineProperty(root, "animate", { value: animate, configurable: true });
    Object.defineProperty(document, "startViewTransition", {
      value: transition,
      configurable: true,
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Jade"), { detail: 1, clientX: 55, clientY: 91 });
      await Promise.resolve();
    });
    expect(animate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ pseudoElement: "::view-transition-new(root)" }),
    );
    expect(animate.mock.calls[0][0].clipPath[0]).toBe("circle(0px at 55px 91px)");
    reduced = true;
    fireEvent.click(screen.getByLabelText("Dark"));
    expect(transition).toHaveBeenCalledTimes(1);
    expect(root.dataset).toMatchObject({ tone: "1", night: "1" });
    fireEvent.change(screen.getByLabelText("Font"), { target: { value: "system" } });
    fireEvent.change(screen.getByLabelText("Font size"), { target: { value: "17" } });
    expect(root.style.getPropertyValue("--font-ui")).toContain("system-ui");
    expect(root.style.getPropertyValue("--reading-size")).toBe("17px");
    settings.unmount();
    render(<LookSheet close={close} />);
    const done = screen.getByText("Done");
    const first = screen.getByLabelText("Close Appearance");
    done.focus();
    expect(fireEvent.keyDown(done, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(done);
    fireEvent.click(screen.getByLabelText("Reset color to theme default"));
    expect(JSON.parse(stored)).toEqual({ theme: "bloom", night: true, font: "system", size: 17 });
    stored = JSON.stringify({ ...getAppearance().prefs, tone: 2 });
    fireEvent(window, new StorageEvent("storage", { key: "agent-team.appearance" }));
    expect(screen.getByLabelText("Rose").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("Reset mode to theme default"));
    expect(root.dataset).toMatchObject({ tone: "2", night: "0" });
    fireEvent.click(screen.getByLabelText("Monochrome"));
    expect(root.dataset).toMatchObject({ tone: "4", night: "0" });
    expect(JSON.parse(stored)).toMatchObject({ tone: 4 });
    fireEvent(window, new StorageEvent("storage", { key: "agent-team.appearance" }));
    expect(screen.getByLabelText("Monochrome").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByText("Reset defaults"));
    expect(JSON.parse(stored)).toEqual({ theme: "bloom" });
    fireEvent.click(screen.getByText("Done"));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(root, "animate");
    Reflect.deleteProperty(document, "startViewTransition");
    cleanup();
    updateAppearance({
      theme: "one-dark",
      tone: undefined,
      night: undefined,
      font: undefined,
      size: undefined,
    });
    stop();
  }
});

it("drags a sheet with the primary pointer and settles or closes by travel", () => {
  const close = vi.fn();
  const { container } = render(
    <div>
      <SheetHandle title="Activity" close={close} />
    </div>,
  );
  const handle = screen.getByText("Activity");
  const sheet = container.firstElementChild as HTMLElement;
  Object.defineProperty(sheet, "offsetHeight", { value: 500 });
  const pointer = (name: string, y: number) =>
    fireEvent(
      handle,
      Object.assign(new Event(name, { bubbles: true }), {
        isPrimary: true,
        button: 0,
        clientY: y,
        pointerId: 1,
      }),
    );
  pointer("pointerdown", 10);
  pointer("pointermove", 29);
  expect(sheet.style.translate).toBe("0 19px");
  pointer("pointerup", 29);
  expect(sheet.style.translate).toBe("");
  pointer("pointerdown", 10);
  pointer("pointermove", 170);
  pointer("lostpointercapture", 170);
  expect(sheet.style.translate).toBe("");
  expect(close).not.toHaveBeenCalled();
  pointer("pointerdown", 10);
  pointer("pointermove", 160);
  pointer("pointerup", 160);
  expect(close).toHaveBeenCalledOnce();
});

function drawer(enabled = true) {
  const toggle = vi.fn();
  function Harness() {
    const ref = useRef<HTMLDivElement>(null);
    useDrawerSwipe(ref, enabled, toggle);
    const messages = useRef<HTMLDivElement>(null);
    useEdgeStretch(messages, enabled ? "w" : undefined);
    return (
      <div ref={ref}>
        <aside className="sidebar">
          <div className="ui-stretch">
            <div className="task-list">
              <span className="task-item" role="button" tabIndex={0}>
                Workspace
              </span>
            </div>
          </div>
        </aside>
        <div className="ui-stretch">
          <div className="messages" ref={messages}>
            <p>Text</p>
            <a />
            <button />
            <pre />
            <code />
            <table />
            <div style={{ overflowX: "auto" }}>
              <b />
            </div>
          </div>
        </div>
      </div>
    );
  }
  const { container } = render(<Harness />);
  const root = container.firstElementChild as HTMLElement;
  const find = (s: string) => root.querySelector(s)!;
  const side = find("aside");
  Object.defineProperty(side, "offsetWidth", { value: 300 });
  function touch(type: string, x = 100, y = 60, time = 0, sel = "p", count = 1) {
    const e = new Event("touch" + type, { bubbles: true, cancelable: true });
    Object.defineProperties(e, {
      touches: {
        value: Array.from({ length: type === "end" ? 0 : count }, () => ({
          identifier: 1,
          clientX: x,
          clientY: y,
        })),
      },
      timeStamp: { value: time },
    });
    fireEvent(find(sel), e);
    return e.defaultPrevented;
  }
  return { toggle, root, side, touch, find };
}

it("closes the drawer from a workspace row without selecting it", () => {
  const { toggle, side, touch, find } = drawer();
  side.classList.add("sidebar-open");
  touch("start", 220, 40, 0, ".task-item");
  touch("move", 65, 43, 200, ".task-item");
  touch("end", 65, 43, 220, ".task-item");
  expect(toggle).toHaveBeenCalledWith(false);
  expect(fireEvent.click(find(".task-item"), { detail: 1 })).toBe(false);
});

it("follows a mid-paragraph swipe, prevents click-through and supports fast swipes and closing", () => {
  const { toggle, root, side, touch, find } = drawer();
  touch("start");
  expect(touch("move", 236, 62, 200)).toBe(true);
  expect((side as HTMLElement).style.transform).toBe("translateX(-164px)");
  touch("end", 236, 62, 400);
  expect(toggle).toHaveBeenCalledWith(true);
  expect(fireEvent.click(find("p"), { detail: 1 })).toBe(false);
  expect(fireEvent.click(find("button"), { detail: 0 })).toBe(true);
  expect(root.hasAttribute("data-dragging")).toBe(false);
  touch("start", 100, 60, 0, "button");
  expect(fireEvent.click(find("button"), { detail: 1 })).toBe(true);
  touch("start");
  touch("move", 146, 64, 40);
  touch("end", 146, 64, 65);
  expect(toggle).toHaveBeenCalledTimes(2);
  side.classList.add("sidebar-open");
  touch("start", 220, 40, 0, "aside");
  touch("move", 65, 43, 200, "aside");
  touch("end", 65, 43, 220, "aside");
  expect(toggle).toHaveBeenLastCalledWith(false);
});

it("yields to edge navigation, controls, native scrolling, selection, dialogs, long press and cancellation", () => {
  const { toggle, side, touch, find } = drawer();
  Object.defineProperty(find("b").parentElement, "scrollWidth", { value: 300 });
  for (const sel of ["a", "button", "pre", "code", "table", "b"]) {
    touch("start", 110, 60, 0, sel);
    expect(touch("move", 260, 66, 80, sel)).toBe(false);
    touch("end");
  }
  touch("start", 8);
  touch("move", 206);
  touch("end");
  touch("start");
  touch("move", 101, 97);
  touch("move", 255);
  touch("end");
  touch("start");
  touch("move", 255, 61, 400);
  touch("end");
  touch("start");
  touch("move", 141, 61, 250);
  touch("end", 141, 61, 500);
  touch("start");
  touch("move", 255);
  touch("cancel");
  touch("end");
  touch("start");
  touch("move", 255);
  touch("start", 255, 60, 20, "p", 2);
  touch("end");
  find("button").setAttribute("aria-modal", "true");
  touch("start");
  touch("move", 255);
  touch("end");
  find("button").removeAttribute("aria-modal");
  window.getSelection()?.selectAllChildren(find("p"));
  touch("start");
  touch("move", 255);
  touch("end");
  window.getSelection()?.removeAllRanges();
  expect(toggle).not.toHaveBeenCalled();
  expect((side as HTMLElement).style.transform).toBe("");
});
it("does not intercept gestures in other themes", () => {
  const { touch, toggle } = drawer(false);
  touch("start");
  expect(touch("move", 255)).toBe(false);
  touch("end");
  expect(toggle).not.toHaveBeenCalled();
});

it("keeps Copy and Copied in a sticky column outside horizontally scrolling code", async () => {
  const text = "export function formatWindow(tokens: number, limit: number) {\n".repeat(60);
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const { container } = render(
      <CodeBlock>
        <code className="hljs">{text}</code>
      </CodeBlock>,
    );
    const block = container.querySelector(".code-block")!;
    const button = screen.getByRole("button", { name: "Copy" });
    expect(block.firstElementChild).toBe(button);
    const code = block.querySelector("pre > code")!;
    code.scrollLeft = 98;
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(text.slice(0, -1));
    expect(button.textContent).toBe("Copied");
    expect(code.scrollLeft).toBe(98);
    expect(css).toMatch(
      /\.code-block \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) 52px/,
    );
    expect(css).toMatch(/\.code-block > pre \{[^}]*grid-area: 1\s*\/\s*1;[^}]*overflow-x: auto/);
    expect(css).toMatch(
      /\.code-block > \.copy-btn \{[^}]*grid-area: 1\s*\/\s*2;[^}]*position: sticky;[^}]*opacity: 1/,
    );
    expect(css).toMatch(/\.code-block > \.copy-btn::after,[^}]*content: none/);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("lets the branch shrink to its prefix and wrap before cutting off Git counters or the PR", () => {
  const { container } = render(
    <div className="workspace-info-bar">
      <GitBar
        git={{ branch: "fix/branch-with-a-long-title", dirty: 21, ahead: 11, behind: 10 }}
        pr={{
          number: 9876,
          title: "Review",
          url: "https://example.test",
          state: "open",
          checks: "success",
          draft: false,
        }}
      />
    </div>,
  );
  expect(container.querySelector(".ws-branch-name")?.textContent).toBe(
    "fix/branch-with-a-long-title",
  );
  expect(Array.from(container.querySelectorAll(".git-badge"), (e) => e.textContent)).toEqual([
    "●21",
    "↑11",
    "↓10",
  ]);
  expect(container.querySelector(".pr-number")?.textContent).toBe("#9876");
  expect(css).toMatch(/\.workspace-info-bar \{[^}]*flex-wrap: wrap/);
  expect(css).toMatch(/\.ws-info-branch \{[^}]*flex: 1 1 min-content/);
  expect(css).toMatch(
    /\.ws-info-branch \{[^}]*grid-template-columns: max-content minmax\(5em, max-content\);[^}]*grid-auto-columns: max-content;[^}]*max-width: max-content;/,
  );
});
it("integrates occupancy into the model with no second progress track", () => {
  const { container, rerender } = render(
    <ModelMeter context={{ tokens: 11, window: 10 }}>astra</ModelMeter>,
  );
  const model = container.querySelector<HTMLElement>(".bloom-meter")!;
  expect(model.style.getPropertyValue("--ctx")).toBe("100%");
  expect(model.classList.contains("ctx-high")).toBe(true);
  expect(model.querySelector(".bloom-usage")?.getAttribute("title")).toContain("11 / 10");
  rerender(<ModelMeter context={{ tokens: 7, window: 10 }}>astra</ModelMeter>);
  expect(model.classList.contains("ctx-warn")).toBe(true);
  rerender(<ModelMeter context={{ tokens: 8, window: 0 }}>astra</ModelMeter>);
  expect(model.textContent).toBe("astra");
  expect(model.style.getPropertyValue("--ctx")).toBe("");
});

it("stretches only at a chat boundary without taking over vertical scroll, selection or a swipe", () => {
  vi.useFakeTimers();
  const { touch, find } = drawer();
  const el = find(".messages") as HTMLElement;
  const factor = () => Number(el.style.scale.split(" ")[1] ?? 1);
  const frame = () => vi.advanceTimersToNextFrame();
  const height = vi.fn(() => 600);
  Object.defineProperties(el, { clientHeight: { value: 300 }, scrollHeight: { get: height } });
  touch("start");
  expect(touch("move", 102, 126)).toBe(false);
  touch("move", 102, 135);
  expect(factor()).toBe(1);
  frame();
  expect(factor()).toBeCloseTo(1 + 0.089 * (1 - Math.exp(-75 / 118)), 10);
  expect(el.style.clipPath).toBe("");
  expect(el.dataset.edge).toBe("top");
  touch("end");
  expect(factor()).toBe(1);
  el.scrollTop = 150;
  touch("start");
  touch("move", 102, 10);
  frame();
  expect(factor()).toBe(1);
  el.scrollTop = 300;
  touch("move", 103, -65);
  touch("move", 103, -72);
  expect(height).toHaveBeenCalledTimes(1);
  frame();
  expect(height).toHaveBeenCalledTimes(2);
  expect(el.dataset.edge).toBe("bottom");
  expect(factor()).toBeGreaterThan(1);
  touch("cancel");
  expect(factor()).toBe(1);
  for (const target of ["button", "pre", "table", "a"]) {
    touch("start", 100, 60, 0, target);
    touch("move", 102, 10, 100, target);
    frame();
    expect(factor()).toBe(1);
  }
  touch("start");
  touch("move", 180, 35);
  frame();
  expect(factor()).toBe(1);
  touch("end");
  touch("start");
  touch("move", 100, 10, 100, "p", 2);
  frame();
  expect(factor()).toBe(1);
  const selection = window.getSelection()!;
  selection.selectAllChildren(find("p"));
  touch("start");
  touch("move", 100, 10);
  frame();
  expect(factor()).toBe(1);
  selection.removeAllRanges();
  expect(css).toMatch(/\.ui-stretch \{[^}]*overflow: clip/);
  expect(css).toMatch(/\.ui-stretch > \[data-pulling\] \{[^}]*will-change: scale/);
  touch("start");
  touch("move", 100, 10);
  touch("end");
  frame();
  expect(factor()).toBe(1);
  vi.useRealTimers();
});
it("stretches the drawer list under the finger without moving the chat", () => {
  vi.useFakeTimers();
  const { touch, find } = drawer();
  touch("start", 40, 70, 0, ".task-item");
  touch("move", 43, 136, 110, ".task-item");
  vi.advanceTimersToNextFrame();
  expect(find(".task-list").getAttribute("data-edge")).toBe("top");
  expect(find(".messages").hasAttribute("data-edge")).toBe(false);
  touch("end", 43, 136, 120, ".task-item");
  expect(find(".task-list").hasAttribute("data-pulling")).toBe(false);
  vi.useRealTimers();
});
it("picks up a second pull from the scale already visible during rebound", () => {
  vi.useFakeTimers();
  const { touch, find } = drawer();
  const el = find(".messages") as HTMLElement;
  touch("start");
  touch("move", 100, 140);
  vi.advanceTimersToNextFrame();
  touch("end");

  const style = getComputedStyle(el);
  vi.spyOn(style, "scale", "get").mockReturnValue("1 1.04");
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
    node === el ? style : computed(node),
  );
  touch("start");
  touch("move", 100, 72);
  vi.advanceTimersToNextFrame();
  expect(Number(el.style.scale.split(" ")[1])).toBeGreaterThan(1.04);
  expect(Number(el.style.scale.split(" ")[1])).toBeLessThan(1.05);
});
it("keeps the chat stationary for reduced motion", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { touch, find } = drawer();
  touch("start");
  touch("move", 102, 151);
  expect(find(".messages").hasAttribute("data-edge")).toBe(false);
});
it("keeps the busy composer in one row with a round attachment and distinct stop controls", () => {
  expect(css).toMatch(/\.input-row \{[^}]*flex-wrap: nowrap;[^}]*align-items: center/);
  expect(css).toMatch(/\.input-row button \{[^}]*align-self: center/);
  expect(css).toMatch(/\.input-row \.btn-attach \{[^}]*border-radius: 50% !important/);
  expect(css).toMatch(/\.input-row \.btn-abort-others \{[^}]*background: color-mix[^;]*!important/);
  expect(css).toMatch(
    /@media \(max-width: 380px\) \{[^]+?\.ws-info-branch \{[^}]*grid-template-columns: max-content minmax\(40px, max-content\);/,
  );
});
it("opens the whole tool row without a Bloom arrow and groups its calls inside the open surface", () => {
  const onLoadDetails = vi.fn();
  const { container } = render(
    <StepGroup
      group={{ step: 0, events: [{ kind: "tool_use", toolName: "Bash", content: "echo hello" }] }}
      onLoadDetails={onLoadDetails}
    />,
  );
  const button = screen.getByRole("button", { name: /1 tool call.*Bash/ });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(css).toMatch(/\.step-header > \.events-toggle \{\s*display: none/);
  expect(css).toMatch(/\.step-group\.open \{[^}]*background:/);
  expect(css).toContain(".step-group > .events-list > .event:last-child");
  fireEvent.click(button.querySelector(".event-chip")!);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(onLoadDetails).toHaveBeenCalledOnce();
  expect(container.querySelector(".step-group.open > .events-list > .event")).toBeTruthy();
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".events-list")).toBeNull();
});

it("shows tool counts, elapsed time and results in both disclosures", () => {
  const tool = {
    kind: "tool_use" as const,
    toolName: "Read",
    content: "**Read** frontend/webview/src/App.tsx",
    durationMs: 38,
    toolResult: "contents",
  };
  const cancel = vi.fn();
  const { container } = render(
    <>
      <StepGroup group={{ step: 0, events: [tool] }} />
      <SubAgentItem
        ev={{
          kind: "subagent_start",
          content: "",
          subagent: {
            taskId: "a",
            description: "Inspect files",
            agentType: "Explore",
            status: "running",
            events: [tool],
          },
        }}
        onCancel={cancel}
      />
    </>,
  );
  const find = (s: string) => container.querySelector<HTMLElement>(s)!;
  expect(find(".step-tools").textContent).toBe("Read");
  expect(find(".subagent-counts").textContent).toContain("1 tool");
  fireEvent.click(find(".step-header"));
  expect(find(".event-time").textContent).toBe("38ms");
  fireEvent.click(find(".event-row .btn-diff"));
  expect(find(".event-result").textContent).toContain("contents");
  fireEvent.click(find(".subagent-header"));
  expect(find(".subagent-details .event-time").textContent).toBe("38ms");
  fireEvent.click(find(".btn-cancel-subagent"));
  expect(cancel).toHaveBeenCalledWith("a");
  expect(find(".subagent-details")).toBeTruthy();
  expect(css).toMatch(/\.subagent-counts \{\s+display: block/);
  expect(css).toMatch(/\.step-tools \{\s+display: flex/);
});

it("reserves one header action slot and bounds suggestions without scrolling the input row", () => {
  expect(css).toMatch(/\.ui-message-action \{[^}]*width: 32px;[^}]*height: 32px/);
  expect(css).toMatch(
    /\.input-area \{[^}]*grid-template-rows: auto minmax\(0, 1fr\) auto;[^}]*max-height/,
  );
  expect(css).toMatch(/\.input-area \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto/);
  expect(css).toMatch(/\.input-area > \.ui-interrupts \{[^}]*grid-area: 3\/1;/);
  expect(css).toMatch(/\.input-row \{[^}]*grid-area: 3\/2\/4\/-1;[^}]*min-width: 0/);
  expect(css).toMatch(
    /\.input-area:has\(\.image-preview-strip\) \.quote-bar \{\s*grid-column: 1\/3/,
  );
  expect(css).toMatch(/\.input-area \.quote-bar ~ \.image-preview-strip \{\s*grid-column: 3/);
  expect(css).toMatch(/\.command-popup, \.mention-popup\) \{[^}]*overflow-y: auto/);
  expect(css).toMatch(/\.input-area \.image-preview-strip \{[^}]*flex-wrap: nowrap/);
});

it("keeps the worker origin link independent of copy", () => {
  const open = vi.fn();
  const { container } = render(
    <MessageItem
      expressive
      agents={[]}
      onOpenWorkspace={open}
      msg={{
        id: "r",
        kind: "user",
        agentId: null,
        status: "done",
        timestamp: 1,
        content: "Progress: all done",
        from: { workspaceId: "other", role: "worker", name: "Layout worker" },
      }}
    />,
  );
  expect(container.querySelector(".message-handoff .message-header .from-author")).toBeTruthy();
  expect(container.querySelector("[data-hold-copy]")).toBeNull();
  fireEvent.click(screen.getByText("Layout worker"));
  expect(open).toHaveBeenCalledExactlyOnceWith("other");
});
it("copies a held outgoing message and a complete Bash command with feedback, excluding results", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  try {
    const common = {
      id: "a",
      agentId: null,
      status: "done" as const,
      timestamp: 1,
      content: "my **draft**",
    };
    const { container, rerender } = render(
      <MessageItem expressive agents={[]} msg={{ ...common, kind: "user" }} />,
    );
    const hold = async (target: Element) => {
      fireEvent(
        target,
        Object.assign(new Event("pointerdown", { bubbles: true }), {
          pointerId: 1,
          clientX: 25,
          clientY: 32,
          button: 0,
          isPrimary: true,
        }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(490);
      });
    };
    expect(container.querySelector(".message-gutter,.avatar-user")).toBeNull();
    await hold(container.querySelector(".message-content")!);
    expect(writeText).toHaveBeenLastCalledWith(common.content);
    expect(screen.getByRole("status").textContent).toBe("Copied");
    rerender(
      <MessageItem
        key="next"
        expressive
        agents={[]}
        msg={{
          ...common,
          id: "next",
          kind: "agent",
          events: [
            {
              kind: "tool_use",
              content: "**Bash** Run test\n\n~~~bash\nnpm test -- --maxWorkers=1\n~~~",
              toolResult: "passed",
              contentOffset: 0,
            },
          ],
        }}
      />,
    );
    fireEvent.click(container.querySelector(".step-header")!);
    await hold(container.querySelector(".event-content pre")!);
    expect(writeText).toHaveBeenLastCalledWith("npm test -- --maxWorkers=1");
    fireEvent.click(container.querySelector(".event-row .btn-diff")!);
    expect(container.querySelector(".event-result [data-hold-copy]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
it("animates a Bloom tool open and keeps the result mounted only while closing", () => {
  const old = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = "bloom";
  const animations: { cancel: () => void; onfinish: null | (() => void) }[] = [];
  const animate = () => {
    const a = { cancel: vi.fn(), onfinish: null };
    animations.push(a);
    return a;
  };
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  try {
    const { container } = render(
      <StepGroup
        group={{
          step: 0,
          events: [{ kind: "tool_use", content: "**Read** source", toolResult: "contents" }],
        }}
      />,
    );
    fireEvent.click(container.querySelector(".step-header")!);
    expect(animations).toHaveLength(1);
    const button = container.querySelector(".event-row .btn-diff")!;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(container.querySelector(".event-result")?.hasAttribute("inert")).toBe(true);
    act(() => {
      animations[animations.length - 1].onfinish?.();
    });
    expect(container.querySelector(".event-result")).toBeNull();
  } finally {
    if (old == null) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = old;
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("animates each preset only while active, with a different strip for every tool phase", () => {
  const base = {
    id: "a",
    name: "Kisara",
    avatar: "avatars/Kisara.jpg",
    model: "model",
    color: "#999",
    isDefault: true,
  };
  const { container, rerender } = render(<BloomSprite agent={base} size={40} />);
  const sprite = container.querySelector<HTMLElement>(".bloom-sprite")!;
  const frames = new Set<string>();
  for (const name of ["Kisara", "Isla", "Alice"]) {
    const agent = { ...base, name, avatar: "avatars/" + name + ".jpg", busy: true };
    for (const [label, phase] of [
      ["Read", "Reading"],
      ["Edit", "Writing"],
      ["Bash", "Running"],
      ["Thinking", "Thinking"],
    ] as const) {
      rerender(<BloomSprite agent={{ ...agent, activity: label }} size={40} />);
      expect(sprite.dataset.form).toBe(name);
      expect(sprite.dataset.current).toBe(phase);
      const strip = spriteFrames(["Kisara", "Isla", "Alice"].indexOf(name), phase);
      expect(strip).toHaveLength(24);
      expect(strip[6]).not.toEqual(strip[0]);
      frames.add(JSON.stringify(strip));
      expect(sprite.querySelectorAll("svg.sprite-loop path")).toHaveLength(2);
      expect(sprite.querySelector("[transform]")).toBeNull();
    }
    rerender(
      <BloomSprite
        agent={agent}
        size={40}
        message={{
          id: "past",
          agentId: agent.id,
          kind: "agent",
          status: "done",
          timestamp: 1,
          content: "sent",
        }}
      />,
    );
    expect(sprite.dataset.current).toBe("Idle");
    expect(sprite.querySelector(".sprite-loop")).toBeNull();
  }
  expect(frames.size).toBe(12);
  expect(spriteFrames(0, "Idle")).toHaveLength(1);
  expect(css).toContain("-webkit-user-select: none");
  expect(css).toContain("user-select: text");
  expect(css).toMatch(/\.input-row \.chat-input \{[^}]*padding: 6px 3px;[^}]*line-height: 1.5;/);
});

const spritePhases = [
  "Idle",
  "Reading",
  "Writing",
  "Thinking",
  "Running",
  "Working",
  "Waiting",
] as const;

function silhouette(points: number[]) {
  let area = 0;
  let radius = 0;
  let innerRadius = Infinity;
  let winding = 0;
  let left = points[0],
    right = left,
    top = points[1],
    bottom = top;
  let x = points[0],
    y = points[1];
  for (let i = 2; i < points.length; i += 6) {
    for (let step = 1; step <= 8; step++) {
      const t = step / 8,
        u = 1 - t;
      const at = (k: number) =>
        points[k - 2] * u ** 3 +
        3 * points[k] * u * u * t +
        3 * points[k + 2] * u * t * t +
        points[k + 4] * t ** 3;
      const nx = at(i),
        ny = at(i + 1);
      left = Math.min(left, nx);
      right = Math.max(right, nx);
      top = Math.min(top, ny);
      bottom = Math.max(bottom, ny);
      radius = Math.max(radius, Math.abs(nx), Math.abs(ny));
      innerRadius = Math.min(innerRadius, Math.hypot(nx, ny));
      winding += Math.atan2(x * ny - y * nx, x * nx + y * ny);
      area += x * ny - y * nx;
      x = nx;
      y = ny;
    }
  }
  return { area: area / 2, radius, innerRadius, winding, left, right, top, bottom };
}

function outlines(pose: ReturnType<typeof sample>) {
  const result: number[][] = [];
  for (const d of paths(pose)) {
    if (!d) continue;
    expect(d).toMatch(/^(M[-.\d ]+C[-.\d ]+Z)+$/);
    for (const part of d.slice(0, -1).split("Z")) {
      const coords = part.slice(1).split(/[C ]/).map(Number);
      expect(coords.slice(-2)).toEqual(coords.slice(0, 2));
      result.push(coords);
    }
  }
  return result;
}

it("balances Session sprite sizes across a whole cycle without scaling Alice's twin stars", () => {
  expect(spriteCss).toMatch(/\.ui-presence \.bloom-sprite \{\s*&\[data-form="Kisara"\]/);
  expect(spriteCss).toMatch(
    /svg \{\s*transform-origin: center;\s*transform-box: border-box;\s*scale: var\(--session-scale, 1\);/,
  );
  expect(spriteCss).toMatch(/prefers-reduced-motion: no-preference[^}]*transition: scale 355ms/);
  const [resting, star, scan] = Array.from(spriteCss.matchAll(/--session-scale: ([\d.]+);/g), (m) =>
    Number(m[1]),
  );
  expect(spriteCss).toMatch(
    /&\[data-form="Alice"\] \{\s*&\[data-current="Idle"\] \{[^}]*\}\s*&\[data-current="Reading"\]/,
  );
  expect(spriteCss).not.toContain('[data-current="Thinking"]');
  for (const phase of spritePhases) {
    const still = phase === "Idle" || phase === "Waiting";
    const factors = [
      still ? resting : 1,
      1,
      phase === "Idle" ? star : phase === "Reading" ? scan : 1,
    ];
    const sizes = factors.map((factor, index) => {
      const strip = spriteFrames(index, phase);
      const unit = (18 * factor) / 52;
      let total = 0;
      const count = strip.length * 4;
      for (let i = 0; i < count; i++) {
        const pieces = outlines(sample(strip, i / count)).map(silhouette);
        const w = Math.max(...pieces.map((p) => p.right)) - Math.min(...pieces.map((p) => p.left));
        const h = Math.max(...pieces.map((p) => p.bottom)) - Math.min(...pieces.map((p) => p.top));
        expect(Math.max(...pieces.map((p) => p.radius)) * unit).toBeLessThan(9);
        total += Math.max(w, h) * unit;
      }
      return total / count;
    });
    expect(Math.max(...sizes) - Math.min(...sizes), phase).toBeLessThan(1.2);
    if (phase === "Idle") expect(Math.min(...sizes)).toBeGreaterThan(14);
  }
});

it("keeps the solid forms light and free of gradients, strokes and interior marks", () => {
  expect(spriteCss).not.toMatch(/gradient|filter:|stroke:/);
  expect(spriteCss).toMatch(/\.ap-tab\.active \.bloom-sprite svg\s*\{\s*fill: var\(--on\)/);
  const { container } = render(
    <>
      {["Kisara", "Isla", "Alice"].map((name) => (
        <BloomSprite key={name} agent={{ name, avatar: name }} size={18} />
      ))}
    </>,
  );
  expect(
    container.querySelector("defs, linearGradient, radialGradient, mask, filter, [stroke]"),
  ).toBeNull();
  for (const [index, count] of [4, 3, 4].entries()) {
    const idle = spriteFrames(index, "Idle")[0];
    expect(idle.base).toHaveLength(2 + 12 * count);
    expect(idle.trail).toEqual([]);
    const { area } = silhouette(idle.base);
    expect(area).toBeGreaterThan(700);
    expect(area).toBeLessThan(1050);
    const pieces = outlines(idle);
    expect(pieces).toHaveLength([4, 1, 1][index]);
    const visibleArea = pieces.reduce((a, p) => a + silhouette(p).area, 0);
    expect(visibleArea).toBeGreaterThan(700);
    expect(visibleArea).toBeLessThan(1050);
    const svg = container.querySelectorAll("svg")[index];
    expect(
      Array.from(svg.querySelectorAll("path"), (p) => p.getAttribute("d")).filter(Boolean),
    ).toEqual(paths(idle).filter(Boolean));
  }
});

it("closes every curve within the view box and keeps the tangent through the loop seam", () => {
  for (const index of [0, 1, 2]) {
    for (const phase of spritePhases) {
      const strip = spriteFrames(index, phase);
      if (phase !== "Idle") expect(paths(strip[0])).not.toEqual(paths(strip[6]));
      expect(paths(sample(strip, 1))).toEqual(paths(strip[0]));
      expect(paths(sample(strip, 19.31))).toEqual(paths(sample(strip, 0.31)));
      for (const key of ["base", "trail"] as const) {
        const start = strip[0][key],
          before = sample(strip, 0.99999)[key],
          after = sample(strip, 0.00001)[key];
        expect(before).toHaveLength(start.length);
        expect(after).toHaveLength(start.length);
        expect(start.every((v, k) => Math.abs(before[k] + after[k] - 2 * v) < 0.0001)).toBe(true);
      }
      for (let i = 0; i < strip.length * 4; i++) {
        const pose = sample(strip, i / (strip.length * 4));
        const pieces = outlines(pose);
        const twin = index === 2 && phase === "Thinking";
        const orbit = index === 2 && phase === "Waiting";
        expect(pieces).toHaveLength(
          twin ? 2 : orbit ? 4 : pose.split < 0.012 ? 1 : [4, 3, 4][index],
        );
        let totalArea = 0;
        for (const points of pieces) {
          const { radius, area } = silhouette(points);
          expect(radius).toBeLessThan(26);
          expect(area).toBeGreaterThan(0);
          totalArea += area;
        }
        expect(totalArea).toBeGreaterThan(50);
        expect(silhouette(pose.base).area).toBeGreaterThan(50);
      }
    }
  }
});

it("carries every petal into a separate ball, with changing depth and no collisions", () => {
  for (const [index, count] of [4, 3, 4].entries()) {
    for (const phase of [
      "Thinking",
      "Reading",
      "Writing",
      "Running",
      "Working",
      "Waiting",
    ] as const) {
      if (index === 2 && phase === "Thinking") continue;
      const strip = spriteFrames(index, phase);
      if (index === 2 && phase === "Waiting") {
        expect(strip.every((p) => p.split === 0 && p.balls.length === 3)).toBe(true);
        continue;
      }
      expect(strip.every((p) => p.balls.length === count)).toBe(true);
      expect(Math.max(...strip.map((p) => p.split))).toBeGreaterThan(0.8);
      if (phase === "Waiting" && index === 0) continue;
      if (phase === "Waiting") expect(strip.every((p) => p.split === 1)).toBe(true);
      const open = Array.from({ length: 96 }, (_, k) => sample(strip, k / 96)).filter(
        (p) => p.split === 1,
      );
      expect(open.length).toBeGreaterThan(4);
      for (const pose of open) {
        for (const [i, { x, y, r }] of pose.balls.entries()) {
          expect(r).toBeGreaterThan(2);
          for (const other of pose.balls.slice(i + 1)) {
            expect(Math.hypot(x - other.x, y - other.y)).toBeGreaterThan(r + other.r);
          }
        }
      }
      if (phase === "Thinking") {
        const areas = open.map((p) => p.balls.map((ball) => ball.r ** 2));
        expect(areas.some((row) => Math.max(...row) > 3 * Math.min(...row))).toBe(true);
        expect(areas.some((row) => row[0] > row[Math.floor(count / 2)])).toBe(true);
        expect(areas.some((row) => row[0] < row[Math.floor(count / 2)])).toBe(true);
      }
    }
  }
});

it("keeps four equally weighted leaves with a narrow open cross at the centre", () => {
  const leaves = outlines(spriteFrames(0, "Idle")[0]).map(silhouette);
  for (const leaf of leaves) {
    const gapX = 2 * Math.min(Math.abs(leaf.left), Math.abs(leaf.right));
    const gapY = 2 * Math.min(Math.abs(leaf.top), Math.abs(leaf.bottom));
    expect(leaf.area).toBeCloseTo(leaves[0].area);
    expect(gapX).toBeCloseTo(gapY);
    expect(gapX).toBeGreaterThan(1.4);
    expect(gapX).toBeLessThan(2.4);
  }
});

it("orbits the four blue and three green balls continuously, including across the seam", () => {
  for (const index of [0, 1]) {
    const strip = spriteFrames(index, "Thinking");
    for (let i = 0; i < 96; i++) {
      const pose = sample(strip, i / 96);
      const next = sample(strip, (i + 1) / 96);
      expect(pose.split).toBe(1);
      const radii = pose.balls.map((b) => b.r);
      expect(Math.max(...radii)).toBeGreaterThan(1.5 * Math.min(...radii));
      for (const [j, b] of pose.balls.entries()) {
        const q = next.balls[j];
        expect(Math.hypot(q.x - b.x, q.y - b.y)).toBeGreaterThan(0.3);
        expect((index ? -1 : 1) * (b.x * q.y - b.y * q.x)).toBeGreaterThan(0);
      }
    }
  }
});

it("balances the visible gaps between adjacent balls over the entire orbit", () => {
  for (const index of [0, 1, 2]) {
    for (const phase of [
      "Thinking",
      "Running",
      "Reading",
      "Waiting",
      "Working",
      "Writing",
    ] as const) {
      const strip = spriteFrames(index, phase);
      for (let i = 0; i < 96; i++) {
        const pose = sample(strip, i / 96);
        if (pose.split !== 1 && phase !== "Waiting") continue;
        const line = phase === "Writing";
        const row = line ? [...pose.balls].sort((a, b) => a.x - b.x) : pose.balls;
        const gaps = row.slice(0, line || pose.satellites ? -1 : row.length).map((p, k) => {
          const q = row[(k + 1) % row.length];
          return Math.hypot(p.x - q.x, p.y - q.y) - p.r - q.r;
        });
        const widest = Math.max(...gaps),
          narrowest = Math.min(...gaps);
        expect(narrowest).toBeGreaterThan(line ? 2.5 : 3);
        expect(widest).toBeLessThan(line ? 4.5 : pose.satellites ? 7.5 : 6.7);
        expect(widest - narrowest).toBeLessThan(line ? 0.85 : 0.5);
        if (line) {
          const first = row[0],
            last = row.at(-1)!;
          expect(Math.abs(first.x - first.r + last.x + last.r)).toBeLessThan(0.02);
        }
      }
    }
  }
});

it("keeps the clover opening as its moving target reaches full separation", () => {
  const idle = spriteFrames(0, "Idle")[0];
  const strip = spriteFrames(0, "Working");
  const at = (ms: number) => transition(idle, sample(strip, ms / 1950), (ms - 455) / 355);
  const before = at(672);
  const after = at(680);
  expect(after.split).toBeGreaterThanOrEqual(before.split);
  for (const frame of [before, after]) {
    expect(outlines(frame).every((p) => p.length === 26)).toBe(true);
  }
});

it("connects only consecutive balls in a row and closes the last gap on a ring", () => {
  const idle = spriteFrames(0, "Idle")[0];
  const links = (pose: ReturnType<typeof sample>) => outlines(pose).filter((p) => p.length > 26);
  expect(links(transition(idle, spriteFrames(0, "Writing")[0], 0.65))).toHaveLength(3);
  expect(links(transition(idle, spriteFrames(0, "Running")[0], 0.61))).toHaveLength(4);
  expect(links(sample(spriteFrames(1, "Working"), 0.25))).toHaveLength(3);
});

it("forms a short curved neck only between close neighbours, with matching curvature at contact", () => {
  const row = spriteFrames(0, "Writing")[0];
  const pair = (gap: number, y: number) =>
    outlines({
      ...row,
      split: 0.8,
      balls: [
        { x: -8 - gap / 2, y, r: 8 },
        { x: 8 + gap / 2, y, r: 8 },
      ],
    })[0];
  const curve = pair(0, 0);
  const end = curve.length - 2;
  const curvature = (offset: number, step: number) => {
    const dx = curve[offset + step] - curve[offset],
      dy = curve[offset + step + 1] - curve[offset + 1];
    const ax = curve[offset + 2 * step] - curve[offset],
      ay = curve[offset + 2 * step + 1] - curve[offset + 1];
    return ((2 / 3) * (dx * ay - dy * ax)) / Math.hypot(dx, dy) ** 3;
  };
  expect(curvature(0, 2)).toBeCloseTo(1 / 8, 2);
  expect(-curvature(end, -2)).toBeCloseTo(1 / 8, 2);
  const waist = (gap: number) => {
    const p = pair(gap, 0);
    return -(p[7] + 3 * p[9] + 3 * p[11] + p[13]) / 8;
  };
  expect(waist(0)).toBeGreaterThan(3.5);
  expect(waist(0)).toBeLessThan(5);
  expect(waist(1)).toBeLessThan(waist(0));
  expect(waist(2)).toBeLessThan(waist(1));
  expect(2 * waist(2)).toBeGreaterThan(7);
  const separating = pair(2.75, 0);
  expect(Math.abs(separating[1]) * 2).toBeGreaterThan(8);
  expect(Math.abs(separating[19])).toBeLessThan(1);
  expect(pair(3, 0)).toHaveLength(26);
  const pairAtOne = pair(1, 0);
  expect(pair(1, 9).every((v, i) => Math.abs(v - pairAtOne[i] - (i % 2 ? 9 : 0)) < 0.01)).toBe(
    true,
  );
});

it("retains a broad shoulder on both an expanding and a receding ball", () => {
  for (const [a, b] of [
    [10, 5],
    [5, 10],
  ]) {
    const [joined] = outlines({
      ...spriteFrames(0, "Writing")[0],
      split: 0.8,
      balls: [
        { x: -a - 0.95, y: 0, r: a },
        { x: b + 0.95, y: 0, r: b },
      ],
    });
    expect(Math.abs(joined[1]) * 2).toBeGreaterThanOrEqual(a);
    expect(Math.abs(joined[37]) * 2).toBeGreaterThanOrEqual(b);
    expect(Math.sign(joined[1] - joined[37])).toBe(Math.sign(b - a));
  }
});

it("joins neighbours on the orbit without drawing a spoke to its centre", () => {
  const idle = spriteFrames(0, "Idle")[0];
  const active = spriteFrames(0, "Running")[0];
  for (const frame of [transition(idle, active, 0.59), transition(active, idle, 0.11)]) {
    const pieces = outlines(frame);
    expect(pieces.some((p) => p.length > 26)).toBe(true);
    for (const p of pieces) {
      const { innerRadius, winding } = silhouette(p);
      expect(innerRadius).toBeGreaterThan(0.5);
      expect(winding).toBeCloseTo(0);
    }
  }
});

it("gives Isla six matching round petals in a single silhouette", () => {
  const [flower] = outlines(spriteFrames(1, "Idle")[0]);
  for (let i = 0; i < 6; i++) {
    const j = 6 * i;
    const midpoint = (k: number) =>
      (flower[k] + 3 * flower[k + 2] + 3 * flower[k + 4] + flower[k + 6]) / 8;
    const angle = (i * Math.PI) / 3;
    const tip = Math.hypot(midpoint(j), midpoint(j + 1));
    expect(tip).toBeGreaterThan(20);
    expect(midpoint(j)).toBeCloseTo(tip * Math.sin(angle), 1);
    expect(midpoint(j + 1)).toBeCloseTo(-tip * Math.cos(angle), 1);
    const valley = Math.hypot(flower[j], flower[j + 1]);
    expect(valley / tip).toBeGreaterThan(0.6);
    expect(valley / tip).toBeLessThan(0.71);
  }
});

it("moves the whole waiting star to the upper left, reveals three corners once and keeps orbiting", () => {
  const idle = spriteFrames(2, "Idle")[0];
  const strip = spriteFrames(2, "Waiting");
  const period = 3906;
  const at = (ms: number) => waitOrbit(idle, strip, ms, period);
  expect(at(0)).toBe(idle);
  expect([140, 245, 335, 440].map((t) => outlines(at(t)).length)).toEqual([1, 2, 3, 4]);
  const start = at(680);
  expect(start.base[0]).toBeLessThan(-9);
  expect(start.base[13]).toBeLessThan(-9);
  expect(start.balls.map(({ x, y }) => [Math.sign(x), Math.sign(y)])).toEqual([
    [1, -1],
    [1, 1],
    [-1, 1],
  ]);
  expect(paths(at(1200))).not.toEqual(paths(start));
  expect(paths(at(1200 + period))).toEqual(paths(at(1200)));
  expect(paths(at(1200 + 2 * period))).toEqual(paths(at(1200)));
  for (let i = 0; i < 120; i++) {
    const pose = at(40 * i);
    const { base, balls } = pose;
    const x = base[0],
      y = base[13],
      scale = (base[1] - y) / idle.base[1];
    expect(pose.split).toBe(0);
    expect(scale).toBeGreaterThan(0.4);
    expect(
      base.every((v, k) => Math.abs(v - (k % 2 ? y : x) - idle.base[k] * scale) < 0.00001),
    ).toBe(true);
    if (i >= 17) {
      expect(balls).toHaveLength(3);
      for (const [j, b] of balls.entries()) {
        expect(b.r).toBeGreaterThan(4);
        expect(Math.hypot(b.x - x, b.y - y)).toBeGreaterThan(25 * scale + b.r);
        for (const q of balls.slice(j + 1))
          expect(Math.hypot(q.x - b.x, q.y - b.y)).toBeGreaterThan(q.r + b.r);
      }
    }
  }
});

it("synchronizes a newly mounted waiting avatar and restarts the entrance on a fresh wait", () => {
  vi.useFakeTimers();
  try {
    const agent = {
      id: "waiting-a",
      name: "Alice",
      avatar: "avatars/Alice.jpg",
      model: "m",
      color: "#fff",
      isDefault: true,
      state: "waiting" as const,
    };
    const view = (extra: boolean) => (
      <>
        <BloomSprite agent={agent} size={18} />
        {extra && <BloomSprite agent={agent} size={40} />}
      </>
    );
    const { container, rerender, unmount } = render(view(false));
    const ds = () =>
      Array.from(container.querySelectorAll("svg"), (svg) =>
        Array.from(svg.querySelectorAll("path"), (p) => p.getAttribute("d")).join(""),
      );
    vi.advanceTimersByTime(140);
    expect(ds()[0].match(/M/g)).toHaveLength(1);
    vi.advanceTimersByTime(1250);
    rerender(view(true));
    vi.advanceTimersByTime(48);
    expect(ds()).toHaveLength(2);
    expect(ds()[1]).toEqual(ds()[0]);
    expect(ds()[0].match(/M/g)).toHaveLength(4);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const again = render(view(false));
    vi.advanceTimersByTime(140);
    expect(again.container.querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(1);
    again.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("retains Alice's twin stars with the foreground exchanging every half turn", () => {
  const orbit = spriteFrames(2, "Thinking");
  expect(silhouette(orbit[6].base).area).toBeGreaterThan(3 * silhouette(orbit[6].trail).area);
  expect(silhouette(orbit[18].trail).area).toBeGreaterThan(3 * silhouette(orbit[18].base).area);
  for (const { base, trail } of [orbit[0], orbit[12]]) {
    const xs = (path: number[]) => path.filter((_, i) => i % 2 === 0);
    const [left, right] = [xs(base), xs(trail)].sort((a, b) => a[0] - b[0]);
    expect(Math.max(...left)).toBeLessThan(Math.min(...right));
  }
});

it("meets at one solid disc on every handoff", () => {
  for (const index of [0, 1, 2]) {
    for (const [i, phase] of spritePhases.entries()) {
      const from = sample(spriteFrames(index, phase), 0.265);
      const to = sample(spriteFrames(index, spritePhases[(i + 1) % spritePhases.length]), 0.71);
      expect(transition(from, to, 0)).toBe(from);
      expect(transition(from, to, 1)).toBe(to);
      for (const t of [0.37999, 0.38]) {
        const pose = transition(from, to, t);
        expect(pose.trail.every((v) => Math.abs(v) < 0.001)).toBe(true);
        expect(pose.split).toBeLessThan(0.001);
        expect(pose.balls.every(({ x, y }) => Math.hypot(x, y) < 0.001)).toBe(true);
        for (let j = 0; j < pose.base.length; j += 6)
          expect(Math.hypot(pose.base[j], pose.base[j + 1])).toBeCloseTo(8.5, 3);
      }
    }
  }
});

it("continues from the visible pose on interruption and settles exactly back to idle", () => {
  vi.useFakeTimers();
  try {
    const agent = {
      id: "a",
      name: "Isla",
      avatar: "I",
      color: "#fff",
      model: "m",
      isDefault: true,
    };
    const { container, rerender } = render(<BloomSprite agent={agent} size={24} />);
    const d = () => Array.from(container.querySelectorAll("path"), (p) => p.getAttribute("d"));
    const idle = d();
    rerender(<BloomSprite agent={{ ...agent, busy: true, activity: "Bash" }} size={24} />);
    vi.advanceTimersByTime(510);
    const running = d();
    expect(running).not.toEqual(idle);
    rerender(<BloomSprite agent={{ ...agent, busy: true, activity: "Read" }} size={24} />);
    expect(d()).toEqual(running);
    vi.advanceTimersByTime(110);
    const reading = d();
    expect(reading).not.toEqual(running);
    rerender(<BloomSprite agent={agent} size={24} />);
    expect(d()).toEqual(reading);
    vi.advanceTimersByTime(100);
    expect(d()).not.toEqual(reading);
    expect(d()).not.toEqual(idle);
    vi.advanceTimersByTime(400);
    expect(d()).toEqual(idle);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the Bloom curves still when motion is reduced", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const raf = vi.spyOn(window, "requestAnimationFrame");
  const { container, rerender } = render(
    <BloomSprite
      agent={{
        id: "a",
        name: "Alice",
        avatar: "avatars/Alice.jpg",
        model: "test",
        color: "#999",
        isDefault: true,
        busy: true,
        activity: "Read",
      }}
      size={40}
    />,
  );
  expect(container.querySelector(".bloom-sprite")?.getAttribute("data-current")).toBe("Reading");
  rerender(
    <BloomSprite
      agent={{
        id: "a",
        name: "Alice",
        avatar: "avatars/Alice.jpg",
        model: "test",
        color: "#999",
        isDefault: true,
        state: "waiting",
      }}
      size={40}
    />,
  );
  expect(Array.from(container.querySelectorAll("path"), (p) => p.getAttribute("d"))).toEqual(
    paths(spriteFrames(2, "Waiting")[0]),
  );
  expect(raf).not.toHaveBeenCalled();
});

it("shares one animation frame across visible avatars and suspends offscreen drawing", () => {
  vi.useFakeTimers();
  let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  const detach = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof notify) {
        notify = callback;
      }
      observe() {}
      unobserve() {}
      disconnect = detach;
    },
  );
  const agent = {
    id: "a",
    name: "Kisara",
    avatar: "K",
    model: "m",
    color: "#fff",
    isDefault: true,
    busy: true,
    activity: "Read",
  };
  const { container, unmount } = render(
    <>
      <BloomSprite agent={agent} size={18} />
      <BloomSprite agent={agent} size={32} />
    </>,
  );
  const [a, b] = container.querySelectorAll("svg");
  const contour = (svg: SVGSVGElement) => svg.querySelector("path")?.getAttribute("d");
  const idle = contour(a);
  expect(vi.getTimerCount()).toBe(0);
  notify([{ target: a, isIntersecting: true }]);
  vi.advanceTimersByTime(500);
  expect(contour(a)).not.toBe(idle);
  expect(contour(b)).toBe(idle);
  notify([{ target: b, isIntersecting: true }]);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersToNextFrame();
  expect(contour(a)).toEqual(contour(b));
  notify([a, b].map((target) => ({ target, isIntersecting: false })));
  const stopped = contour(a);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(500);
  expect(contour(a)).toBe(stopped);
  unmount();
  expect(detach).toHaveBeenCalledOnce();
});
