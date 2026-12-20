import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "./renderExpressive";
import { fireEvent, act } from "@testing-library/react";
import { ExpressiveMessage } from "../src/ui/PressCopy";
import { EventItem, MessageItem, StepGroup } from "../src/chat/messages";
import { MdBlock } from "../src/chat/markdown";
import { FileOpenContext } from "../src/chat/fileRef";
import type { AgentInfo, Message, StreamEvent } from "../src/state/useServer";

const agents: AgentInfo[] = [
  { id: "a1", name: "Alice", model: "m", avatar: "🤖", color: "#888", isDefault: true },
];

const reply = [
  "## Done",
  "",
  "See `server/local/history_db/a_b.ts` and foo_bar/baz.cpp, or C:\\Users\\ykiko\\x_y.txt.",
  "",
  "- item one",
  "",
  "```bash",
  "cd /tmp/foo_bar && ls *.cpp",
  "echo [x]",
  "```",
].join("\n");

const message = (over: Partial<Message> = {}): Message => ({
  id: "m1",
  kind: "agent",
  agentId: "a1",
  content: reply,
  timestamp: 0,
  status: "done",
  events: [],
  ...over,
});

function select(range: Range) {
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function rangeOver(start: Node, startOffset: number, end: Node, endOffset: number): Range {
  const r = document.createRange();
  r.setStart(start, startOffset);
  r.setEnd(end, endOffset);
  return r;
}

// What a copy from the selection puts on the clipboard as text, or null
// when the handler leaves it to the browser.
function copied(target: Element): string | null {
  let text: string | null = null;
  const ev = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", {
    value: { setData: (_type: string, value: string) => (text = value) },
  });
  target.dispatchEvent(ev);
  return text;
}

function textNodeOf(el: Element): Text {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  return walker.nextNode() as Text;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  // The tests set their own on the document, over its prototype's.
  Reflect.deleteProperty(document, "execCommand");
});

describe("copying a selection from a reply", () => {
  const renderReply = () => render(<MessageItem msg={message()} agents={agents} />).container;

  it("copies paths in prose as they read, without markdown escapes", () => {
    const c = renderReply();
    const p = [...c.querySelectorAll(".message-content p")].find((e) =>
      e.textContent.startsWith("See"),
    )!;
    const r = document.createRange();
    r.selectNodeContents(p);
    select(r);
    expect(copied(p)).toBe(
      "See `server/local/history_db/a_b.ts` and foo_bar/baz.cpp, or C:\\Users\\ykiko\\x_y.txt.",
    );
  });

  it("copies part of a path in inline code as plain text", () => {
    const c = renderReply();
    const code = c.querySelector(".message-content p code")!;
    const text = textNodeOf(code);
    select(rangeOver(text, "server/local/".length, text, text.length));
    expect(copied(code)).toBe("history_db/a_b.ts");
  });

  it("copies a whole inline code as its text, without backticks", () => {
    const c = renderReply();
    const code = c.querySelector(".message-content p code")!;
    const r = document.createRange();
    r.selectNode(code);
    select(r);
    expect(copied(code)).toBe("server/local/history_db/a_b.ts");
  });

  it("copies lines selected in a code block as they are, but the last line break", () => {
    const c = renderReply();
    const code = c.querySelector(".message-content pre code")!;
    select(rangeOver(code, 0, code, code.childNodes.length));
    expect(copied(code)).toBe("cd /tmp/foo_bar && ls *.cpp\necho [x]");
  });

  it("still copies a whole reply as markdown: heading, list and fence", () => {
    const c = renderReply();
    const content = c.querySelector(".message-content")!;
    const r = document.createRange();
    r.selectNodeContents(content);
    select(r);
    const md = copied(content)!;
    expect(md).toContain("## Done");
    expect(md).toMatch(/^[-*] +item one$/m);
    expect(md).toContain("```bash\ncd /tmp/foo_bar && ls *.cpp\necho [x]\n```");
    expect(md).not.toContain("Copy");
  });

  it("copies a code block selected whole as its code", () => {
    const c = renderReply();
    const pre = c.querySelector(".message-content pre")!;
    const r = document.createRange();
    r.setStartBefore(pre);
    r.setEndAfter(pre);
    select(r);
    expect(copied(pre)).toBe("cd /tmp/foo_bar && ls *.cpp\necho [x]");
  });

  it("copies a code block's line taken by a triple click without its fence", () => {
    const c = render(
      <MessageItem msg={message({ content: "```bash\nnpm test\n```\n\nafter" })} agents={agents} />,
    ).container;
    const code = c.querySelector(".message-content pre code")!;
    const after = [...c.querySelectorAll(".message-content p")].at(-1)!;
    select(rangeOver(textNodeOf(code), 0, after, 0));
    expect(copied(code)).toBe("npm test");
  });

  it("copies a path taken by a triple click as the path, the next one starting with code", () => {
    const c = render(
      <MessageItem
        msg={message({ content: "`src/a_b.ts`\n\n`next.ts` follows" })}
        agents={agents}
      />,
    ).container;
    const [first, next] = c.querySelectorAll(".message-content p code");
    select(rangeOver(textNodeOf(first), 0, textNodeOf(next), 0));
    expect(copied(first)).toBe("src/a_b.ts");
  });

  it("copies a code block's last line taken by a triple click, a tool step after it", () => {
    const content = "```bash\nnpm test\n```\n\nafter";
    const read: StreamEvent = {
      kind: "tool_use",
      toolName: "Read",
      content: "**Read** `a.ts`",
      contentOffset: content.indexOf("after"),
    };
    const c = render(
      <MessageItem msg={message({ content, events: [read] })} agents={agents} />,
    ).container;
    const code = c.querySelector(".message-content pre code")!;
    const after = [...c.querySelectorAll(".message-content p")].at(-1)!;
    expect(c.querySelector(".step-header")).not.toBeNull();
    select(rangeOver(textNodeOf(code), 0, textNodeOf(after), 0));
    expect(copied(code)).toBe("npm test");
  });

  it("copies a path in a link as the path", () => {
    const c = render(
      <MessageItem msg={message({ content: "[`src/a_b.ts`](src/a_b.ts)" })} agents={agents} />,
    ).container;
    const p = c.querySelector(".message-content p")!;
    const r = document.createRange();
    r.selectNodeContents(p);
    select(r);
    expect(copied(p)).toBe("src/a_b.ts");
  });

  it("leaves table cells Firefox selected one by one to the browser", () => {
    const c = render(
      <MessageItem
        msg={message({ content: "| a | b |\n|---|---|\n| x_y | 2 |" })}
        agents={agents}
      />,
    ).container;
    const cells = [...c.querySelectorAll(".message-content td")].map((td) => {
      const r = document.createRange();
      r.selectNode(td);
      return r;
    });
    vi.stubGlobal("getSelection", () => ({
      isCollapsed: false,
      rangeCount: cells.length,
      getRangeAt: (i: number) => cells[i],
    }));
    expect(copied(c.querySelector("td")!)).toBeNull();
  });

  it("fences a code block holding a fence of its own with a longer one", () => {
    const c = render(
      <MessageItem
        msg={message({ content: "Write:\n\n````md\n```ts\nx\n```\n````" })}
        agents={agents}
      />,
    ).container;
    const content = c.querySelector(".message-content")!;
    const r = document.createRange();
    r.selectNodeContents(content);
    select(r);
    expect(copied(content)).toBe("Write:\n\n````md\n```ts\nx\n```\n````");
  });

  it("copies all of a selection Firefox splits around a Copy button", () => {
    const c = render(
      <MessageItem msg={message({ content: "intro\n\n```\nls\n```\n\noutro" })} agents={agents} />,
    ).container;
    const content = c.querySelector(".message-content")!;
    // Split around the button, the code block's first child.
    const block = content.querySelector(".code-block")!;
    const before = rangeOver(content, 0, block, 0);
    const after = document.createRange();
    after.setStart(block, 1);
    after.setEndAfter(content.lastChild!);
    vi.stubGlobal("getSelection", () => ({
      isCollapsed: false,
      rangeCount: 2,
      getRangeAt: (i: number) => [before, after][i],
    }));
    expect(copied(content)).toBe("intro\n\n```\nls\n```\n\noutro");
  });

  it("copies a command selected in a tool call as it is", () => {
    const bash: StreamEvent = {
      kind: "tool_use",
      toolName: "Bash",
      content: "**Bash**\n```bash\nrm -rf build_dir/*\nnpm test -- --filter=a_b\n```",
      contentOffset: reply.length,
    };
    const c = render(<MessageItem msg={message({ events: [bash] })} agents={agents} />).container;
    fireEvent.click(c.querySelector(".step-header")!);
    const code = c.querySelector(".event-content pre code")!;
    select(rangeOver(code, 0, code, code.childNodes.length));
    expect(copied(code)).toBe("rm -rf build_dir/*\nnpm test -- --filter=a_b");
  });

  it("copies a tool's path selected in its block as the path", () => {
    const read: StreamEvent = {
      kind: "tool_use",
      toolName: "Read",
      content: "**Read** `/home/u/snap_test/a_b.ts`",
      contentOffset: reply.length,
    };
    const c = render(<MessageItem msg={message({ events: [read] })} agents={agents} />).container;
    fireEvent.click(c.querySelector(".step-header")!);
    const line = c.querySelector(".event-summary-line")!;
    const r = document.createRange();
    r.selectNodeContents(line);
    select(r);
    expect(copied(line)).toBe("/home/u/snap_test/a_b.ts");
  });
});

describe("ViewImage tool previews", () => {
  const event = (path: string): StreamEvent => ({
    kind: "tool_use",
    toolName: "ViewImage",
    content: "**ViewImage** `" + path + "`",
    toolResult: "done",
  });
  it.each([
    ["D:\\Work Photos\\进度 #5.png", "D:/Work Photos/进度 #5.png"],
    ["/tmp/a b/100%20.png", "/tmp/a b/100%20.png"],
    ["assets/card.webp", "assets/card.webp"],
    ["/tmp/a`b.png", "/tmp/a`b.png"],
  ])(
    "opens %s from the expanded chip and path, keeping the step and result controls separate",
    (path, expected) => {
      const open = vi.fn();
      const { container } = render(
        <FileOpenContext.Provider value={open}>
          <StepGroup group={{ step: 1, events: [event(path)] }} />
        </FileOpenContext.Provider>,
      );
      const toggle = container.querySelector(".step-header")!;
      expect(toggle.querySelector("button,[role=button]")).toBeNull();
      fireEvent.click(toggle);
      expect(open).not.toHaveBeenCalled();
      const chip = container.querySelector("button.event-chip")!;
      expect(chip.textContent).toBe("ViewImage");
      fireEvent.click(chip);
      const code = container.querySelector("code.file-ref")!;
      expect(code.textContent).toBe(path);
      fireEvent.click(code);
      fireEvent.keyDown(code, { key: "Enter" });
      fireEvent.keyDown(code, { key: " " });
      fireEvent.click(container.querySelector(".btn-diff")!);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(container.querySelector(".event-result")?.textContent).toContain("done");
      expect(open.mock.calls).toEqual([[expected], [expected], [expected], [expected]]);
    },
  );
  it("links intact history once and leaves truncated, remote and unrelated tool rows as text", () => {
    const open = vi.fn(),
      load = vi.fn();
    const complete = event("/work/shot.png");
    const row = (ev: StreamEvent) => (
      <FileOpenContext.Provider value={open}>
        <EventItem ev={ev} onLoadDetails={load} />
      </FileOpenContext.Provider>
    );
    const { container, rerender } = render(<EventItem ev={complete} />);
    expect(container.querySelector(".file-ref")).toBeNull();
    for (const ev of [
      { ...complete, content: "**ViewImage** `/work/lo…", bodyLength: 250 },
      event("https://example.test/photo.png"),
      event("//host/path/file.png"),
      { ...complete, toolName: "Read" },
      { ...complete, content: complete.content + "\ntrailing content" },
    ]) {
      rerender(row(ev));
      expect(
        container.querySelector(".event-row .file-ref,.event-summary-line .file-ref"),
      ).toBeNull();
    }
    rerender(row({ ...complete, bodyLength: complete.content.length, toolName: undefined }));
    fireEvent.click(container.querySelector(".event-summary-line .file-ref")!);
    expect(open).toHaveBeenCalledExactlyOnceWith("/work/shot.png");
    expect(load).not.toHaveBeenCalled();
  });
  it("copies the original Bloom path on hold without previewing on release", async () => {
    vi.useFakeTimers();
    const open = vi.fn(),
      writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const path = "D:\\工作\\one.png";
      const { container } = render(
        <ExpressiveMessage.Provider value>
          <FileOpenContext.Provider value={open}>
            <EventItem ev={event(path)} />
          </FileOpenContext.Provider>
        </ExpressiveMessage.Provider>,
      );
      const code = container.querySelector("code.file-ref")!;
      const down = () =>
        fireEvent(
          code,
          Object.assign(new Event("pointerdown", { bubbles: true }), {
            pointerId: 1,
            clientX: 24,
            clientY: 21,
            button: 0,
            isPrimary: true,
          }),
        );
      down();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(path);
      fireEvent.click(code, { detail: 1 });
      expect(open).not.toHaveBeenCalled();
      down();
      fireEvent.click(code, { detail: 1 });
      expect(open).toHaveBeenCalledExactlyOnceWith("D:/工作/one.png");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("selecting a file reference", () => {
  const renderRef = (open: (ref: string) => void) =>
    render(
      <FileOpenContext.Provider value={open}>
        <MdBlock>{"See `src/a_b.ts`."}</MdBlock>
      </FileOpenContext.Provider>,
    ).container.querySelector("code.file-ref")!;

  // A drag from x = 0 to x = 40, the selection made on the way.
  function drag(ref: Element, makeSelection: () => void) {
    fireEvent.mouseDown(ref, { clientX: 0, clientY: 0 });
    makeSelection();
    fireEvent.click(ref, { clientX: 40, clientY: 0 });
  }

  it("does not open the file when a drag selecting the path ends in a click", () => {
    const open = vi.fn();
    const ref = renderRef(open);
    const text = textNodeOf(ref);
    drag(ref, () => select(rangeOver(text, 4, text, text.length)));
    // Again, over a part of what is selected.
    drag(ref, () => select(rangeOver(text, 0, text, 4)));
    // Backwards, past its start.
    const before = textNodeOf(ref.parentElement!);
    drag(ref, () => select(rangeOver(before, 2, text, text.length)));
    expect(open).not.toHaveBeenCalled();
  });

  it("opens it on a click, a selected path too", () => {
    const open = vi.fn();
    const ref = renderRef(open);
    fireEvent.mouseDown(ref, { clientX: 5, clientY: 5 });
    fireEvent.click(ref, { clientX: 5, clientY: 5 });
    expect(open).toHaveBeenCalledTimes(1);
    // The browser clears the selection only after the click.
    const text = textNodeOf(ref);
    select(rangeOver(text, 4, text, text.length));
    fireEvent.mouseDown(ref, { clientX: 5, clientY: 5 });
    fireEvent.click(ref, { clientX: 6, clientY: 5 });
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith("src/a_b.ts");
  });
});

// Over plain http (a phone on the LAN) navigator.clipboard does not exist;
// in VS Code's browser it may refuse to write.
describe("Copy buttons", () => {
  // execCommand("copy") copies what is selected in the focused field.
  function stubExecCommand() {
    const copiedTexts: string[] = [];
    const exec = vi.fn((cmd: string) => {
      const el = document.activeElement;
      if (cmd !== "copy" || !(el instanceof HTMLTextAreaElement)) return false;
      copiedTexts.push(el.value.slice(el.selectionStart, el.selectionEnd));
      return true;
    });
    document.execCommand = exec;
    return copiedTexts;
  }

  async function click(button: Element) {
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
  }

  it("copies a code block without the clipboard API", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const texts = stubExecCommand();
    const { container } = render(<MdBlock>{"```sh\nls foo_bar/\n```"}</MdBlock>);
    const button = container.querySelector(".copy-btn")!;
    // Beside the block, not inside what scrolls sideways.
    expect(button.parentElement!.className).toBe("code-block");
    expect(button.nextElementSibling!.tagName).toBe("PRE");
    expect(container.querySelector("pre .copy-btn")).toBeNull();
    await click(button);
    expect(texts).toEqual(["ls foo_bar/"]);
    expect(button.textContent).toBe("Copied");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("falls back when the clipboard API refuses", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: { writeText: () => Promise.reject(new Error("not allowed")) },
    });
    const texts = stubExecCommand();
    const { container } = render(<MdBlock>{"```\nx\n```"}</MdBlock>);
    await click(container.querySelector(".copy-btn")!);
    expect(texts).toEqual(["x"]);
  });

  it("says nothing was copied when neither way works", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    document.execCommand = vi.fn(() => false);
    const { container } = render(<MdBlock>{"```\nx\n```"}</MdBlock>);
    const button = container.querySelector(".copy-btn")!;
    await click(button);
    expect(button.textContent).toBe("Copy");
  });

  it("puts the focus back where it was", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    stubExecCommand();
    const { container } = render(
      <>
        <textarea defaultValue="draft" />
        <MdBlock>{"```\nx\n```"}</MdBlock>
      </>,
    );
    const draft = container.querySelector("textarea")!;
    draft.focus();
    await click(container.querySelector(".copy-btn")!);
    expect(document.activeElement).toBe(draft);
  });

  it("copies a tool's path or pattern from its block, as the block shows it", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { container } = render(
      <>
        <EventItem
          ev={{ kind: "tool_use", toolName: "Read", content: "**Read** `/home/u/a_b.ts`" }}
        />
        <EventItem
          ev={{ kind: "tool_use", toolName: "Grep", content: "**Grep** `foo_bar` in `src/`" }}
        />
      </>,
    );
    const [read, grep] = container.querySelectorAll(".event-summary-line .copy-btn");
    await click(read);
    expect(writeText).toHaveBeenLastCalledWith("/home/u/a_b.ts");
    expect(read.textContent).toBe("Copied");
    await click(grep);
    expect(writeText).toHaveBeenLastCalledWith("foo_bar in src/");
  });

  it("offers a copy of a path a summary page kept whole", () => {
    const { container } = render(
      <EventItem
        ev={{ kind: "tool_use", toolName: "Read", content: "**Read** `/a/b.ts`", bodyLength: 18 }}
        onLoadDetails={() => {}}
      />,
    );
    expect(container.querySelector(".event-summary-line .copy-btn")).not.toBeNull();
  });

  it("offers no copy of a path a summary page cut short", () => {
    const cut = "**Read** `/" + "a".repeat(190) + "…";
    const { container } = render(
      <EventItem
        ev={{ kind: "tool_use", toolName: "Read", content: cut, bodyLength: 260 }}
        onLoadDetails={() => {}}
      />,
    );
    expect(container.querySelector(".event-summary-line code")).not.toBeNull();
    expect(container.querySelector(".event-summary-line .copy-btn")).toBeNull();
  });

  it("copies a tool's plain result", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { container, getByText } = render(
      <EventItem
        ev={{
          kind: "tool_use",
          toolName: "Bash",
          content: "**Bash**\n```bash\nls\n```",
          toolResult: "a_b.ts\nc.ts",
        }}
      />,
    );
    fireEvent.click(getByText(/^Result/));
    await click(container.querySelector(".event-result .copy-btn")!);
    expect(writeText).toHaveBeenCalledWith("a_b.ts\nc.ts");
  });

  it("copies a result that came on its own", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { container, getByText } = render(
      <EventItem ev={{ kind: "tool_result", content: "a_b.ts\r\n" }} />,
    );
    fireEvent.click(getByText(/^Result ·/));
    await click(container.querySelector(".event-result .copy-btn")!);
    expect(writeText).toHaveBeenCalledWith("a_b.ts");
  });
});

describe("Bloom tool call folding", () => {
  function expanded(bloom = true) {
    const open = vi.fn();
    const events: StreamEvent[] = [
      {
        kind: "tool_use",
        toolName: "Read",
        content: "**Read** `src/call.ts`",
        toolResult: "output",
      },
      { kind: "tool_use", toolName: "ViewImage", content: "**ViewImage** `assets/a.png`" },
    ];
    const { container } = render(
      <ExpressiveMessage.Provider value={bloom}>
        <FileOpenContext.Provider value={open}>
          <StepGroup group={{ step: 1, events }} />
        </FileOpenContext.Provider>
      </ExpressiveMessage.Provider>,
    );
    const find = (selector: string) => container.querySelector(selector)!;
    const header = find(".step-header");
    fireEvent.click(header);
    return {
      find,
      open,
      body: find(".event-summary-line code"),
      isOpen: () => header.getAttribute("aria-expanded") === "true",
    };
  }
  const point = (x = 21, y = 30) => ({ clientX: x, clientY: y, identifier: 1 });
  function tap(el: Element, p = point()) {
    fireEvent.touchStart(el, { touches: [p] });
    return fireEvent.touchEnd(el, { touches: [], changedTouches: [p] });
  }
  it("folds from a browser double click inside the result, leaving selection and nested controls alone", () => {
    const { find, open, isOpen, body } = expanded();
    const file = find("code.file-ref");
    fireEvent.click(file);
    expect(open).toHaveBeenCalledExactlyOnceWith("assets/a.png");
    for (const el of [file, find(".event-chip.file-ref"), find(".btn-diff"), find(".copy-btn")])
      fireEvent.doubleClick(el);
    const range = document.createRange();
    range.selectNodeContents(body);
    select(range);
    fireEvent.doubleClick(body);
    expect(isOpen()).toBe(true);
    window.getSelection()!.removeAllRanges();
    fireEvent.click(find(".btn-diff"));
    const result = find(".event-result code");
    fireEvent.click(result);
    expect(isOpen()).toBe(true);
    fireEvent.doubleClick(result);
    expect(isOpen()).toBe(false);
    fireEvent.click(find(".step-header"));
    expect(isOpen()).toBe(true);
  });
  it("accepts two nearby short touches without a synthetic double click and cancels the compatibility click", () => {
    const { find, body, isOpen } = expanded();
    tap(find("code.file-ref"));
    tap(find("code.file-ref"));
    tap(body);
    expect(isOpen()).toBe(true);
    expect(tap(body, point(25, 31))).toBe(false);
    expect(isOpen()).toBe(false);
  });
  it("ignores drags, scrolling, cancellation, multiple fingers, long presses and distant or late taps", () => {
    vi.useFakeTimers();
    try {
      const { body, isOpen } = expanded();
      const start = () => fireEvent.touchStart(body, { touches: [point()] });
      const end = () => fireEvent.touchEnd(body, { touches: [], changedTouches: [point()] });
      tap(body);
      fireEvent.scroll(body);
      tap(body);
      start();
      fireEvent.touchMove(body, { touches: [point(55)] });
      end();
      tap(body);
      start();
      fireEvent.touchCancel(body);
      tap(body);
      fireEvent.touchStart(body, { touches: [point(), { ...point(45), identifier: 2 }] });
      end();
      tap(body);
      start();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      end();
      tap(body);
      tap(body, point(80));
      act(() => {
        vi.advanceTimersByTime(400);
      });
      tap(body, point(80));
      expect(isOpen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not change other themes", () => {
    const { body, isOpen } = expanded(false);
    fireEvent.doubleClick(body);
    tap(body);
    tap(body);
    expect(isOpen()).toBe(true);
  });
});
