import { TurnFixture } from "./turnFixture";
import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, act, render } from "@testing-library/react";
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
  const renderReply = () => render(<TurnFixture message={message()} agents={agents} />).container;

  it("copies paths in prose as they read, without markdown escapes", () => {
    const c = renderReply();
    const p = [...c.querySelectorAll(".yoke-prose p")].find((e) =>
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
    const code = c.querySelector(".yoke-prose p code")!;
    const text = textNodeOf(code);
    select(rangeOver(text, "server/local/".length, text, text.length));
    expect(copied(code)).toBe("history_db/a_b.ts");
  });

  it("copies a whole inline code as its text, without backticks", () => {
    const c = renderReply();
    const code = c.querySelector(".yoke-prose p code")!;
    const r = document.createRange();
    r.selectNode(code);
    select(r);
    expect(copied(code)).toBe("server/local/history_db/a_b.ts");
  });

  it("copies lines selected in a code block as they are, but the last line break", () => {
    const c = renderReply();
    const code = c.querySelector(".yoke-prose pre code")!;
    select(rangeOver(code, 0, code, code.childNodes.length));
    expect(copied(code)).toBe("cd /tmp/foo_bar && ls *.cpp\necho [x]");
  });

  it("still copies a whole reply as markdown: heading, list and fence", () => {
    const c = renderReply();
    const content = c.querySelector(".yoke-prose")!;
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
    const pre = c.querySelector(".yoke-prose pre")!;
    const r = document.createRange();
    r.setStartBefore(pre);
    r.setEndAfter(pre);
    select(r);
    expect(copied(pre)).toBe("cd /tmp/foo_bar && ls *.cpp\necho [x]");
  });

  it("copies a code block's line taken by a triple click without its fence", () => {
    const c = render(
      <TurnFixture
        message={message({ content: "```bash\nnpm test\n```\n\nafter" })}
        agents={agents}
      />,
    ).container;
    const code = c.querySelector(".yoke-prose pre code")!;
    const after = [...c.querySelectorAll(".yoke-prose p")].at(-1)!;
    select(rangeOver(textNodeOf(code), 0, after, 0));
    expect(copied(code)).toBe("npm test");
  });

  it("copies a path taken by a triple click as the path, the next one starting with code", () => {
    const c = render(
      <TurnFixture
        message={message({ content: "`src/a_b.ts`\n\n`next.ts` follows" })}
        agents={agents}
      />,
    ).container;
    const [first, next] = c.querySelectorAll(".yoke-prose p code");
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
      <TurnFixture message={message({ content, events: [read] })} agents={agents} />,
    ).container;
    const code = c.querySelector(".yoke-prose pre code")!;
    const after = [...c.querySelectorAll(".yoke-prose p")].at(-1)!;
    expect(c.querySelector(".trajectory-summary")).not.toBeNull();
    select(rangeOver(textNodeOf(code), 0, textNodeOf(after), 0));
    expect(copied(code)).toBe("npm test");
  });

  it("copies a path in a link as the path", () => {
    const c = render(
      <TurnFixture message={message({ content: "[`src/a_b.ts`](src/a_b.ts)" })} agents={agents} />,
    ).container;
    const p = c.querySelector(".yoke-prose p")!;
    const r = document.createRange();
    r.selectNodeContents(p);
    select(r);
    expect(copied(p)).toBe("src/a_b.ts");
  });

  it("leaves table cells Firefox selected one by one to the browser", () => {
    const c = render(
      <TurnFixture
        message={message({ content: "| a | b |\n|---|---|\n| x_y | 2 |" })}
        agents={agents}
      />,
    ).container;
    const cells = [...c.querySelectorAll(".yoke-prose td")].map((td) => {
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
      <TurnFixture
        message={message({ content: "Write:\n\n````md\n```ts\nx\n```\n````" })}
        agents={agents}
      />,
    ).container;
    const content = c.querySelector(".yoke-prose")!;
    const r = document.createRange();
    r.selectNodeContents(content);
    select(r);
    expect(copied(content)).toBe("Write:\n\n````md\n```ts\nx\n```\n````");
  });

  it("copies all of a selection Firefox splits around a Copy button", () => {
    const c = render(
      <TurnFixture
        message={message({ content: "intro\n\n```\nls\n```\n\noutro" })}
        agents={agents}
      />,
    ).container;
    const content = c.querySelector(".yoke-prose")!;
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
    expect(button.parentElement!.className).toBe("code-block-head");
    expect(button.closest("pre")).toBeNull();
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
});
