import { describe, expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { InlineMd, MdBlock, ProsePathContext, prosePaths } from "../src/chat/markdown";
import { FileOpenContext } from "../src/chat/fileRef";
import { reachable, refFrom } from "../src/project/NotesView";

describe("paths in prose", () => {
  it("are those with a folder, a file or a trailing slash, without the sentence's stop", () => {
    const found = (t: string) => prosePaths(t).map((f) => f.text);
    expect(
      found("法进 notes/ideas.md。清单在 notes/release/docs-truth.md，见 src/a.cpp:12."),
    ).toEqual(["notes/ideas.md", "notes/release/docs-truth.md", "src/a.cpp:12"]);
    expect(found("规则进 notes/rules/，剩下的")).toEqual(["notes/rules/"]);
    expect(found("R/V/H, and/or, https://example.com/a.md, a.md, 2026/10/09")).toEqual([]);
    // Slashes between words, alternatives, and a brace expansion.
    for (const t of [
      "孤儿/ABA/无上界问题",
      "客户端/inspect/索引快照",
      "UTF-16/CRLF/代理对",
      "zig/emscripten/裸机",
      "改成了 .cppm/.cpp。",
      "读 clice.toml/compile_commands.json",
      "README/CHANGELOG 都改",
      "docs/{en,zh}/cli/analyze.md",
    ]) {
      expect(found(t), t).toEqual([]);
    }
    expect(found("见 @types/node/index.d.ts、$XDG_CACHE_HOME/clice/、a+b/c.md")).toEqual([]);
    expect(found("见.github/workflows/ci.yml和.clangd/index/")).toEqual([
      ".github/workflows/ci.yml",
      ".clangd/index/",
    ]);
  });

  it("link only when the board can open them", () => {
    const root = "/repo/clice";
    expect(reachable("src/a.cpp", root)).toBe(true);
    expect(reachable("notes/a.md", root)).toBe(true);
    expect(reachable("/repo/clice/src/a.cpp", root)).toBe(true);
    expect(reachable("../repro/a.cpp", root)).toBe(false);
    expect(reachable("/tmp/hunt/a.cpp", root)).toBe(false);
    expect(reachable("/repo/clice-old/a.cpp", root)).toBe(false);
    expect(reachable("~/x/a.cpp", root)).toBe(false);
    expect(reachable("src/../../x.cpp", root)).toBe(false);
    expect(reachable("notes/../../x.md", root)).toBe(false);
    expect(reachable("src/../a.cpp", root)).toBe(true);
    const { container } = render(
      <FileOpenContext.Provider value={vi.fn()}>
        <ProsePathContext.Provider value={(p) => reachable(p, root)}>
          <MdBlock>{"见 /tmp/hunt/a.cpp、`../repro/b.cpp`、[c](/tmp/c.md) 和 src/d.cpp。"}</MdBlock>
        </ProsePathContext.Provider>
      </FileOpenContext.Provider>,
    );
    expect([...container.querySelectorAll(".file-ref")].map((e) => e.textContent)).toEqual([
      "src/d.cpp",
    ]);
  });

  it("link only where the board turns them on", () => {
    const open = vi.fn();
    const text = "见 notes/ideas.md。";
    const { container, rerender } = render(<MdBlock>{text}</MdBlock>);
    expect(container.querySelector(".file-ref")).toBeNull();
    rerender(
      <FileOpenContext.Provider value={open}>
        <ProsePathContext.Provider value={() => true}>
          <MdBlock>{text}</MdBlock>
        </ProsePathContext.Provider>
      </FileOpenContext.Provider>,
    );
    fireEvent.click(container.querySelector(".file-ref")!);
    expect(open).toHaveBeenCalledWith("notes/ideas.md");
  });

  it("make one link of a code span in a link", () => {
    const open = vi.fn();
    const { container } = render(
      <FileOpenContext.Provider value={open}>
        <ProsePathContext.Provider value={() => true}>
          <InlineMd>{"see [`src/a.cpp`](src/b.cpp)"}</InlineMd>
        </ProsePathContext.Provider>
      </FileOpenContext.Provider>,
    );
    expect(container.querySelector(".file-ref .file-ref")).toBeNull();
    fireEvent.click(container.querySelector(".file-ref")!);
    expect(open.mock.calls).toEqual([["src/b.cpp"]]);
  });

  it("resolve ./ and ../ against the note that names them", () => {
    expect(refFrom("notes/release/docs-truth.md", "../ideas.md")).toBe("notes/ideas.md");
    expect(refFrom("notes/release/docs-truth.md", "./x.md")).toBe("notes/release/x.md");
    expect(refFrom("notes/release/docs-truth.md", "src/a.cpp")).toBe("src/a.cpp");
  });
});
