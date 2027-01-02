import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, act } from "@testing-library/react";
import { FilesPanel, languageFor, type CodeQuote, type FileView } from "../src/panels/FilesPanel";
import type { FileRoot } from "../src/core/file-target";
import { fileRoots } from "../src/panels/scope";
import { FileOpenContext, fileTarget, inlineFileRef, parseFileRef } from "../src/chat/fileRef";
import { MdBlock } from "../src/chat/markdown";
import type { Workspace } from "../src/state/useServer";

describe("parseFileRef", () => {
  it("preserves a literal hash in a Windows inline filename", () => {
    expect(inlineFileRef("D:\\pics\\chart#dark.png")).toBe("D:/pics/chart#dark.png");
    expect(inlineFileRef("D:/docs/guide.md#install")).toBe("D:/docs/guide.md");
  });
  it.each(["plots/chart#5.png", "/tmp/chart#5.png"])("keeps %s intact", (path) => {
    expect(inlineFileRef(path)).toBe(path);
  });
  it("distinguishes numeric section anchors from line ranges", () => {
    expect(parseFileRef("docs/guide.md#2026-release")).toEqual({ path: "docs/guide.md" });
    expect(parseFileRef("docs/guide.md#2026-2028")).toEqual({
      path: "docs/guide.md",
      line: 2026,
      endLine: 2028,
    });
  });
  it("reads paths with lines and ranges", () => {
    expect(parseFileRef("src/a.ts")).toEqual({ path: "src/a.ts" });
    expect(parseFileRef("src/a.ts:12")).toEqual({ path: "src/a.ts", line: 12 });
    expect(parseFileRef("src/a.ts:12-20")).toEqual({ path: "src/a.ts", line: 12, endLine: 20 });
    expect(parseFileRef("src/a.ts:12:5")).toEqual({ path: "src/a.ts", line: 12 });
    expect(parseFileRef("a.cpp#L3-L9")).toEqual({ path: "a.cpp", line: 3, endLine: 9 });
    expect(parseFileRef("/tmp/report")).toEqual({ path: "/tmp/report" });
    expect(parseFileRef("~/notes/")).toEqual({ path: "~/notes/" });
    expect(parseFileRef("README.md")).toEqual({ path: "README.md" });
  });

  it("does not take code or prose for a file", () => {
    // An extension alone (".cpp") names a kind of file, not one.
    for (const s of [
      "ws.send",
      "true/false",
      "npm run build",
      "https://x.com/a.ts",
      "",
      ".cpp",
      ".cfg",
    ]) {
      expect(parseFileRef(s), s).toBeNull();
    }
  });

  it("does not take commands, routes, patterns, sites or Windows paths for a file", () => {
    for (const s of [
      "/compact",
      "/model",
      "/\\d+/",
      "src/*.ts",
      "C:\\Users\\me\\a.ts",
      "C:\\Users\\me\\a.ts:12",
      "C:/Users/me/a.ts",
      "example.com/index.html",
    ]) {
      expect(parseFileRef(s), s).toBeNull();
    }
  });

  it("knows files by name, line anchors without an L, and drops other anchors", () => {
    expect(parseFileRef(".gitignore")).toEqual({ path: ".gitignore" });
    expect(parseFileRef("Makefile:3")).toEqual({ path: "Makefile", line: 3 });
    expect(parseFileRef("docker/Dockerfile")).toEqual({ path: "docker/Dockerfile" });
    expect(parseFileRef("src/a.ts#12")).toEqual({ path: "src/a.ts", line: 12 });
    expect(parseFileRef("docs/guide.md#setup")).toEqual({ path: "docs/guide.md" });
    expect(parseFileRef("/api/file")).toEqual({ path: "/api/file" });
  });
});

describe("languageFor", () => {
  it("maps file names to highlighter languages", () => {
    expect(languageFor("/a/b.tsx")).toBe("typescript");
    expect(languageFor("x/Makefile")).toBe("makefile");
    expect(languageFor("CMakeLists.txt")).toBeNull();
    expect(languageFor("notes.MD")).toBe("markdown");
  });
});

describe("FilesPanel", () => {
  let views: Record<string, FileView | { error: string; status: number }>;
  const requested: string[] = [];

  beforeEach(() => {
    requested.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const path = new URLSearchParams(url.split("?")[1]).get("path")!;
        requested.push(path);
        const v = views[path] ?? { error: "No such file or directory", status: 404 };
        const status = "status" in v ? v.status : 200;
        return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(v) });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    // The tests set their own on the document, over its prototype's.
    Reflect.deleteProperty(document, "execCommand");
  });

  const open = (path: string, line?: number, endLine?: number, roots: FileRoot[] = []) =>
    render(<FilesPanel wsId="w1" target={{ path, line, endLine }} roots={roots} />);

  it("shows code with line numbers, highlighted, marking the referenced lines", async () => {
    views = {
      "src/a.ts": {
        kind: "text",
        path: "/w/src/a.ts",
        size: 40,
        content: "const a = 1;\nconst b = 2;\nexport { a, b };\n",
        truncated: false,
      },
    };
    const { container } = open("src/a.ts", 2, 3);
    await waitFor(() => expect(container.querySelector(".code-view")).not.toBeNull());
    expect(container.querySelector(".code-gutter")!.textContent).toBe("1\n2\n3");
    expect(container.querySelector(".code-text .hljs-keyword")).not.toBeNull();
    const mark = container.querySelector(".code-mark") as HTMLElement;
    expect([mark.style.top, mark.style.height]).toEqual(["18px", "36px"]);
    expect(container.querySelector(".fp-path")!.textContent).toBe("/w/src/a.ts");
  });

  it("lists a folder and opens what is clicked", async () => {
    views = {
      ".": {
        kind: "dir",
        path: "/w",
        truncated: false,
        entries: [
          { name: "src", dir: true, size: 0 },
          { name: "README.md", dir: false, size: 2048 },
        ],
      },
    };
    const { container, getByText } = open(".");
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    expect(getByText("2.0 KB")).toBeTruthy();
    fireEvent.click(
      [...container.querySelectorAll(".dir-entry")].find((e) => e.textContent === "src/")!,
    );
    await waitFor(() => expect(requested.at(-1)).toBe("/w/src"));
  });

  it("renders markdown, with its source a click away and relative links resolved", async () => {
    views = {
      "docs/guide.md": {
        kind: "text",
        path: "/w/docs/guide.md",
        size: 30,
        content: "# Guide\n\nSee [the api](api/ref.md#L4).\n",
        truncated: false,
      },
    };
    const { container, getByText } = open("docs/guide.md");
    await waitFor(() => expect(container.querySelector(".file-markdown h1")).not.toBeNull());
    fireEvent.click(getByText("Source"));
    expect(container.querySelector(".code-view")).not.toBeNull();
    fireEvent.click(getByText("Preview"));
    fireEvent.click(container.querySelector(".file-markdown .file-ref")!);
    await waitFor(() => expect(requested.at(-1)).toBe("/w/docs/api/ref.md"));
  });

  it("resolves images beside Windows markdown and reports a broken preview", async () => {
    views = {
      "guide.md": {
        kind: "text",
        path: "D:\\docs\\guide.md",
        size: 30,
        content: "![chart](../plots/a%23b.png)",
        truncated: false,
      },
      "D:/plots/a#b.png": { kind: "image", path: "D:\\plots\\a#b.png", size: 10 },
    };
    const { container, findByText, findByAltText } = open("guide.md");
    fireEvent.click(await findByText("chart"));
    const image = await findByAltText("D:\\plots\\a#b.png");
    expect(requested).toEqual(["guide.md", "D:/plots/a#b.png"]);
    fireEvent.error(image);
    expect(container.querySelector(".file-error")?.textContent).toContain("Image unavailable");
    expect(container.querySelector("a[href*='file/raw']")).toBeNull();
    expect(container.querySelector("button.fp-download")).toBeTruthy();
  });

  it("reads a note's paths as the board does: notes/, ./ from the note, the rest from the session", async () => {
    const note = (path: string, content: string, ref?: string): FileView => ({
      kind: "text",
      path,
      size: content.length,
      content,
      truncated: false,
      ...(ref && { ref }),
    });
    views = {
      "notes/plan.md": note(
        "/p/notes/plan.md",
        "See `notes/rules.md`, `./steps.md` and `server/local/http.ts`.",
        "notes/plan.md",
      ),
      "docs/guide.md": note("/w/docs/guide.md", "See `notes/rules.md`."),
    };
    const follow = async (file: string, i: number) => {
      const { container, unmount } = open(file);
      await waitFor(() =>
        expect(container.querySelector(".file-markdown .file-ref")).not.toBeNull(),
      );
      fireEvent.click(container.querySelectorAll(".file-markdown .file-ref")[i]);
      await waitFor(() => expect(requested.at(-1)).not.toBe(file));
      unmount();
      return requested.at(-1);
    };
    expect(await follow("notes/plan.md", 0)).toBe("/p/notes/rules.md");
    expect(await follow("notes/plan.md", 1)).toBe("/p/notes/steps.md");
    expect(await follow("notes/plan.md", 2)).toBe("server/local/http.ts");
    // In a file of the repository, notes/ is a folder beside it.
    expect(await follow("docs/guide.md", 0)).toBe("/w/docs/notes/rules.md");
  });

  it("quotes a note under its full path, which agents are told", async () => {
    views = {
      "notes/plan.md": {
        kind: "text",
        path: "/p/notes/plan.md",
        size: 3,
        content: "a\nb\n",
        truncated: false,
        ref: "notes/plan.md",
      },
    };
    const asked: CodeQuote[] = [];
    const { container, getByText } = render(
      <FilesPanel
        wsId="w1"
        target={{ path: "notes/plan.md" }}
        roots={[]}
        onAsk={(q) => asked.push(q)}
      />,
    );
    await waitFor(() => expect(container.querySelector(".file-markdown")).not.toBeNull());
    fireEvent.click(getByText("Source"));
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(container.querySelector(".code-text")!);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    fireEvent.click(container.querySelector(".fp-ask")!);
    expect(asked).toEqual([
      { path: "/p/notes/plan.md", lang: "markdown", from: 1, to: 2, text: "a\nb" },
    ]);
    document.getSelection()!.removeAllRanges();
  });

  it("shows images, inline PDFs, names binaries, and reports errors", async () => {
    views = {
      "p.png": { kind: "image", path: "/w/p.png", size: 10 },
      "doc.pdf": { kind: "binary", path: "/w/doc.pdf", size: 4200 },
      "ascii.pdf": {
        kind: "text",
        path: "/w/ascii.pdf",
        size: 64,
        content: "%PDF-1.4\n%%EOF\n",
        truncated: false,
      },
      "stream.pdf": { kind: "binary", path: "/w/stream.pdf", size: 12 * 1024 * 1024 },
      "huge.pdf": { kind: "binary", path: "/w/huge.pdf", size: 260 * 1024 * 1024 },
      "b.bin": { kind: "binary", path: "/w/b.bin", size: 3000 },
    };
    const img = open("p.png");
    await waitFor(() => expect(img.container.querySelector("img")).not.toBeNull());
    expect(img.container.querySelector("img")!.getAttribute("src")).toBe(
      "api/file/raw?ws=w1&path=%2Fw%2Fp.png",
    );
    img.unmount();
    const pdf = open("doc.pdf");
    await waitFor(() => expect(pdf.container.querySelector(".pdf-reader")).not.toBeNull());
    expect(pdf.container.querySelector(".pdf-reader")!.getAttribute("data-pdf-src")).toBe(
      "api/file/raw?ws=w1&path=%2Fw%2Fdoc.pdf",
    );
    pdf.unmount();
    const asciiPdf = open("ascii.pdf");
    await waitFor(() => expect(asciiPdf.container.querySelector(".pdf-reader")).not.toBeNull());
    asciiPdf.unmount();
    const streamPdf = open("stream.pdf");
    await waitFor(() => expect(streamPdf.container.querySelector(".pdf-reader")).not.toBeNull());
    streamPdf.unmount();
    const hugePdf = open("huge.pdf");
    await waitFor(() =>
      expect(hugePdf.container.textContent).toContain("PDF · 260.0 MB · Download to view"),
    );
    hugePdf.unmount();
    const bin = open("b.bin");
    await waitFor(() => expect(bin.container.textContent).toContain("Binary file · 2.9 KB"));
    bin.unmount();
    const missing = open("gone.txt");
    await waitFor(() =>
      expect(missing.container.querySelector(".file-error")!.textContent).toBe(
        "No such file or directory",
      ),
    );
  });

  it("switches between the project's folders, naming a path outside them", async () => {
    views = {
      "/repo": { kind: "dir", path: "/repo", truncated: false, entries: [] },
      "/repo/.worktrees/fix": {
        kind: "dir",
        path: "/repo/.worktrees/fix",
        truncated: false,
        entries: [],
      },
      "/tmp/x.log": { kind: "text", path: "/tmp/x.log", size: 2, content: "x\n", truncated: false },
    };
    const roots = [
      { label: "repo · main", path: "/repo" },
      { label: "fix · fix/crash", path: "/repo/.worktrees/fix" },
    ];
    const { container, getByLabelText } = open("/repo", undefined, undefined, roots);
    const select = getByLabelText("Folder") as HTMLSelectElement;
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    expect(select.value).toBe("/repo");
    fireEvent.change(select, { target: { value: "/repo/.worktrees/fix" } });
    await waitFor(() => expect(requested.at(-1)).toBe("/repo/.worktrees/fix"));
    await waitFor(() => expect(select.value).toBe("/repo/.worktrees/fix"));
    const elsewhere = open("/tmp/x.log", undefined, undefined, roots);
    await waitFor(() => expect(elsewhere.container.querySelector(".code-view")).not.toBeNull());
    const other = elsewhere.getAllByLabelText("Folder").at(-1) as HTMLSelectElement;
    expect(other.value).toBe("");
    expect(other.selectedOptions[0].textContent).toBe("Elsewhere");
  });

  it("shows a markdown file opened at a line as source, with the line marked", async () => {
    views = {
      "docs/plan.md": {
        kind: "text",
        path: "/w/docs/plan.md",
        size: 20,
        content: "# Plan\n\n- one\n- two\n",
        truncated: false,
      },
    };
    const { container, getByText } = open("docs/plan.md", 3);
    await waitFor(() => expect(container.querySelector(".code-mark")).not.toBeNull());
    fireEvent.click(getByText("Preview"));
    expect(container.querySelector(".file-markdown h1")).not.toBeNull();
  });

  it("goes up from a path the server has not resolved, not to the root", async () => {
    views = {};
    const { container } = open(".");
    await waitFor(() => expect(container.querySelector(".file-error")).not.toBeNull());
    fireEvent.click(container.querySelector('[title="Parent folder"]')!);
    await waitFor(() => expect(requested.at(-1)).toBe(".."));
  });

  it("says Copied only when the path was copied", async () => {
    views = {};
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const { container, getByTitle } = open("x");
    await waitFor(() => expect(container.querySelector(".file-error")).not.toBeNull());
    document.execCommand = vi.fn(() => false);
    fireEvent.click(getByTitle("Copy path"));
    await new Promise((r) => setTimeout(r, 20));
    expect(getByTitle("Copy path").textContent).toBe("Copy");
  });

  it("copies the path over plain http, where the clipboard API is missing", async () => {
    views = {};
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    let copied = "";
    document.execCommand = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    const { container, getByTitle } = open("x");
    await waitFor(() => expect(container.querySelector(".file-error")).not.toBeNull());
    fireEvent.click(getByTitle("Copy path"));
    await waitFor(() => expect(getByTitle("Copy path").textContent).toBe("Copied"));
    expect(copied).toBe("x");
  });

  it("shows paths from the folder's own name, the full path on hover", async () => {
    views = {
      "src/a.ts": { kind: "text", path: "/w/src/a.ts", size: 2, content: "x\n", truncated: false },
    };
    const { container } = open("src/a.ts", undefined, undefined, [{ label: "w", path: "/w" }]);
    await waitFor(() => expect(container.querySelector(".code-view")).not.toBeNull());
    const shown = container.querySelector(".fp-path")!;
    expect(shown.textContent).toBe("w/src/a.ts");
    expect(shown.getAttribute("title")).toBe("/w/src/a.ts");
  });

  it("offers no folder choice for a single workspace", async () => {
    views = { ".": { kind: "dir", path: "/w", truncated: false, entries: [] } };
    const { container, queryByLabelText } = open(".", undefined, undefined, [
      { label: "w", path: "/w" },
    ]);
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    expect(queryByLabelText("Folder")).toBeNull();
  });
});

describe("fileRoots", () => {
  const ws = (id: string, cwd: string, over: Partial<Workspace> = {}): Workspace =>
    ({ id, name: id, cwd, agents: [], messages: [], createdAt: 0, ...over }) as Workspace;

  it("lists each live session's folder once, with its branch", () => {
    expect(
      fileRoots([
        ws("lead", "/repo", { git: { branch: "main" } as Workspace["git"] }),
        ws("w1", "/repo"),
        ws("w2", "/repo/.worktrees/fix", { git: { branch: "fix/crash" } as Workspace["git"] }),
        ws("old", "/repo/.worktrees/old", { archivedAt: 1 }),
      ]),
    ).toEqual([
      { label: "repo · main", path: "/repo", wsId: "lead" },
      { label: "fix · fix/crash", path: "/repo/.worktrees/fix", wsId: "w2" },
    ]);
  });
});

describe("file references in replies", () => {
  const md = (text: string, open?: (r: string) => void) =>
    render(
      <FileOpenContext.Provider value={open ?? null}>
        <MdBlock>{text}</MdBlock>
      </FileOpenContext.Provider>,
    );

  it("opens inline code that names a file, and local links", () => {
    const open = vi.fn();
    const { container } = md(
      "Fixed in `scripts/start-combined.ts:1182`, see [notes](/tmp/notes.md). Call `ws.send`.",
      open,
    );
    const refs = [...container.querySelectorAll(".file-ref")];
    expect(refs.map((r) => r.textContent)).toEqual(["scripts/start-combined.ts:1182", "notes"]);
    fireEvent.click(refs[0]);
    fireEvent.click(refs[1]);
    expect(open.mock.calls).toEqual([["scripts/start-combined.ts:1182"], ["/tmp/notes.md"]]);
  });

  const refs = (text: string) => {
    const open = vi.fn();
    const { container, unmount } = md(text, open);
    for (const r of container.querySelectorAll(".file-ref")) fireEvent.click(r);
    const html = container.innerHTML;
    unmount();
    return { calls: open.mock.calls.map((c: unknown[]) => c[0]), html };
  };

  it("opens local images and document links through the same file viewer", () => {
    const result = refs(
      [
        "![chart](plots/chart.png)",
        "![](<file:///D:/My%20Plots/趋势.png>)",
        "[report](sandbox:/mnt/data/report.pdf)",
        "![plot](D:\\plots\\chart.png)",
        "[code](D:/repo/app.ts#L3)",
        "`C:\\plots\\chart.png`",
        "`sandbox:/mnt/data/chart.png`",
      ].join(" "),
    );
    expect(result.html).not.toContain("<img");
    expect(result.calls).toEqual([
      "plots/chart.png",
      "D:/My Plots/趋势.png",
      "/mnt/data/report.pdf",
      "D:/plots/chart.png",
      "D:/repo/app.ts#L3",
      "C:/plots/chart.png",
      "/mnt/data/chart.png",
    ]);
  });

  it("keeps line numbers on Windows links and strips section anchors from code", () => {
    expect(fileTarget("D:/My Project/app.ts#L2-L6")).toEqual({
      path: "D:/My Project/app.ts",
      line: 2,
      endLine: 6,
    });
    expect(refs("`docs/guide.md#install` `plots\\result.png`").calls).toEqual([
      "docs/guide.md",
      "plots/result.png",
    ]);
  });

  it("keeps web images compact and leaves linked images with a single action", () => {
    const result = refs("![remote](https://example.org/p.png) [![thumb](small.png)](full.png)");
    expect(result.html).not.toContain("<img");
    expect(result.html).toContain('href="https://example.org/p.png"');
    expect(result.calls).toEqual(["full.png"]);
  });

  it("does not open unsupported image schemes or network shares", () => {
    const result = refs(
      "![x](javascript:alert) ![y](file://server/share.png) ![z](%5C%5Cserver%5Cfile.png) [a](unknown:/tmp/file)",
    );
    expect(result.calls).toEqual([]);
    expect(result.html).not.toMatch(/<img|<a /);
  });

  it("opens links whose target has a line, or a file:// scheme", () => {
    expect(refs("[a](a.ts:12) and [b](file:///home/me/b.ts)").calls).toEqual([
      "a.ts:12",
      "/home/me/b.ts",
    ]);
  });

  it("opens link targets decoded, without a query or a section anchor", () => {
    expect(
      refs("[说明](docs/说明.md) [x](<my file.md>) [s](docs/setup.md#install) [q](a.ts?plain=1)")
        .calls,
    ).toEqual(["docs/说明.md", "my file.md", "docs/setup.md", "a.ts"]);
    expect(refs("[l](src/a.ts#L3)").calls).toEqual(["src/a.ts#L3"]);
  });

  it("leaves page anchors plain and mail links as links", () => {
    const { calls, html } = refs("[Install](#install) [mail](mailto:a@b.c)");
    expect(calls).toEqual([]);
    expect(html).toContain('href="mailto:a@b.c"');
  });

  it("opens code inside a link once, as the link", () => {
    expect(refs("[`src/a.ts`](https://github.com/o/r/blob/main/src/a.ts#L3)").calls).toEqual([]);
    expect(refs("[`src/a.ts`](src/a.ts:12)").calls).toEqual(["src/a.ts:12"]);
  });

  it("opens from the keyboard", () => {
    const open = vi.fn();
    const { container } = md("See `src/a.ts:3`.", open);
    const ref = container.querySelector(".file-ref") as HTMLElement;
    expect(ref.tabIndex).toBe(0);
    fireEvent.keyDown(ref, { key: "Enter" });
    expect(open).toHaveBeenCalledWith("src/a.ts:3");
  });

  it("stays plain text where there is no workspace to open it in", () => {
    const { container } = md("Fixed in `scripts/start-combined.ts:1182`.");
    expect(container.querySelector(".file-ref")).toBeNull();
  });
});

describe("the Files panel's bar and listing", () => {
  let views: Record<string, FileView>;
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const path = new URLSearchParams(url.split("?")[1]).get("path")!;
        const v = views[path];
        return Promise.resolve({
          ok: !!v,
          status: v ? 200 : 404,
          json: () => Promise.resolve(v ?? { error: "No such file or directory" }),
        });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const repoRoots: FileRoot[] = [
    { label: "repo · main", path: "/repo" },
    { label: "fix · fix/crash", path: "/repo/.worktrees/fix" },
  ];
  const open = (path: string, roots: FileRoot[]) =>
    render(<FilesPanel wsId="w1" target={{ path }} roots={roots} />);
  const text = (path: string): FileView => ({
    kind: "text",
    path,
    size: 2,
    content: "x\n",
    truncated: false,
  });

  it("lists a folder without a '..' row, the folder picker inline after Up", async () => {
    views = {
      "/repo/src": {
        kind: "dir",
        path: "/repo/src",
        truncated: false,
        entries: [
          { name: "a.ts", dir: false, size: 10 },
          { name: "lib", dir: true, size: 0 },
        ],
      },
    };
    const { container } = open("/repo/src", repoRoots);
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    const names = [...container.querySelectorAll(".dir-entry-name")].map((n) => n.textContent);
    expect(names).toEqual(["a.ts", "lib/"]);
    const bar = container.querySelector(".fp-bar")!;
    expect([...bar.children].slice(0, 3).map((c) => c.className)).toEqual([
      "fp-btn fp-up",
      "fp-roots",
      "fp-path",
    ]);
  });

  it("shows a path from the deepest folder holding it, '/' at a folder's top", async () => {
    views = {
      "/repo/.worktrees/fix/src/a.ts": text("/repo/.worktrees/fix/src/a.ts"),
      "/repo": { kind: "dir", path: "/repo", truncated: false, entries: [] },
      ".": { kind: "dir", path: "/w", truncated: false, entries: [] },
    };
    const inTree = open("/repo/.worktrees/fix/src/a.ts", repoRoots);
    await waitFor(() => expect(inTree.container.querySelector(".code-view")).not.toBeNull());
    expect(inTree.container.querySelector(".fp-path")!.textContent).toBe("src/a.ts");
    inTree.unmount();
    const top = open("/repo", repoRoots);
    await waitFor(() => expect(top.container.querySelector(".dir-view")).not.toBeNull());
    expect(top.container.querySelector(".fp-path")!.textContent).toBe("/");
    top.unmount();
    const single = open(".", [{ label: "w", path: "/w" }]);
    await waitFor(() => expect(single.container.querySelector(".dir-view")).not.toBeNull());
    expect(single.container.querySelector(".fp-path")!.textContent).toBe("w");
    expect(single.container.querySelector(".fp-path")!.getAttribute("title")).toBe("/w");
  });

  it("counts a path under the root folder '/' as in it", async () => {
    views = { "/etc/hosts": text("/etc/hosts") };
    const { container, getByLabelText } = open("/etc/hosts", [
      { label: "root", path: "/" },
      { label: "repo", path: "/repo" },
    ]);
    await waitFor(() => expect(container.querySelector(".code-view")).not.toBeNull());
    expect((getByLabelText("Folder") as HTMLSelectElement).value).toBe("/");
    expect(container.querySelector(".fp-path")!.textContent).toBe("etc/hosts");
  });
});
