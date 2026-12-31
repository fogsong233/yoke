import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RAW_LIMIT } from "yoke-wire/protocol/files";
import {
  HTML_PREVIEW_CSP,
  HtmlPreview,
  injectPreviewCsp,
  isHtmlPath,
} from "../src/panels/htmlPreview";
import { FilesPanel, type FileView } from "../src/panels/FilesPanel";
import { FileExplorer } from "../src/panels/PreviewPanes";

describe("htmlPreview helpers", () => {
  it("matches .html and .htm paths case-insensitively", () => {
    expect(isHtmlPath("index.html")).toBe(true);
    expect(isHtmlPath("dir/DEMO.HTM")).toBe(true);
    expect(isHtmlPath("/repo/a.Html")).toBe(true);
    expect(isHtmlPath("page.xhtml")).toBe(false);
    expect(isHtmlPath("index.html.bak")).toBe(false);
    expect(isHtmlPath("app.ts")).toBe(false);
    expect(isHtmlPath("README.md")).toBe(false);
  });

  it("injects strict zero-egress CSP right after <head> without allow-same-origin", () => {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}" />`;
    expect(HTML_PREVIEW_CSP).toContain("default-src 'none'");
    expect(HTML_PREVIEW_CSP).toContain("script-src 'unsafe-inline'");
    expect(HTML_PREVIEW_CSP).toContain("style-src 'unsafe-inline'");
    expect(HTML_PREVIEW_CSP).toContain("img-src data: blob:");
    expect(HTML_PREVIEW_CSP).toContain("font-src data: blob:");
    expect(HTML_PREVIEW_CSP).toContain("media-src data: blob:");
    expect(HTML_PREVIEW_CSP).toContain("connect-src 'none'");
    expect(HTML_PREVIEW_CSP).toContain("form-action 'none'");
    expect(HTML_PREVIEW_CSP).toContain("base-uri 'none'");
    expect(meta).not.toContain("allow-same-origin");

    const normal =
      '<!doctype html><html><head lang="en"><title>Demo</title></head><body>ok</body></html>';
    expect(injectPreviewCsp(normal)).toBe(
      `<!doctype html><html><head lang="en">${meta}<title>Demo</title></head><body>ok</body></html>`,
    );

    const uppercase = "<HTML><HEAD><title>Up</title></HEAD></HTML>";
    expect(injectPreviewCsp(uppercase)).toBe(`<HTML><HEAD>${meta}<title>Up</title></HEAD></HTML>`);

    const commentedHead = "<!-- <head> -->\n<html><head><style></style></head></html>";
    expect(injectPreviewCsp(commentedHead)).toBe(
      `<!-- <head> -->\n<html><head>${meta}<style></style></head></html>`,
    );

    const headerOnly = "<header>Top</header><main>Body</main>";
    expect(injectPreviewCsp(headerOnly)).toBe(`${meta}${headerOnly}`);

    const htmlOnly = "<!DOCTYPE html><html><body>Hi</body></html>";
    expect(injectPreviewCsp(htmlOnly)).toBe(`<!DOCTYPE html><html>${meta}<body>Hi</body></html>`);

    const doctypeOnly = "<!DOCTYPE html><p>Hi</p>";
    expect(injectPreviewCsp(doctypeOnly)).toBe(`<!DOCTYPE html>${meta}<p>Hi</p>`);

    const fragment = "<h1>Hello</h1>";
    expect(injectPreviewCsp(fragment)).toBe(`${meta}<h1>Hello</h1>`);

    const bom = "\uFEFF<h1>Hello</h1>";
    expect(injectPreviewCsp(bom)).toBe(`\uFEFF${meta}<h1>Hello</h1>`);

    const scriptBeforeHead = "<script>fetch('https://evil.example')</script><head></head>";
    expect(injectPreviewCsp(scriptBeforeHead)).toBe(`${meta}${scriptBeforeHead}`);
  });
});

describe("HtmlPreview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders inline HTML in an opaque-origin sandboxed iframe", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { container } = render(
      <HtmlPreview
        content="<!doctype html><html><head></head><body><h1>Hi</h1></body></html>"
        truncated={false}
        size={64}
        rawUrl="api/file/raw?ws=w1&path=demo.html"
        title="demo.html"
        onShowSource={vi.fn()}
      />,
    );
    const frame = container.querySelector("iframe.file-html-frame") as HTMLIFrameElement;
    expect(frame).not.toBeNull();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("title")).toBe("demo.html");
    expect(frame.getAttribute("srcdoc")).toContain(HTML_PREVIEW_CSP);
    expect(frame.getAttribute("srcdoc")).toContain("<h1>Hi</h1>");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fetches full raw text when truncated HTML is below RAW_LIMIT", async () => {
    let resolveText!: (value: string) => void;
    const textPromise = new Promise<string>((resolve) => {
      resolveText = resolve;
    });
    const fetchSpy = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        text: () => textPromise,
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { container } = render(
      <HtmlPreview
        content="<html><head></head><body>partial"
        truncated={true}
        size={RAW_LIMIT - 1}
        rawUrl="api/file/raw?ws=w1&path=big.html"
        title="big.html"
        onShowSource={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading full HTML preview");
    expect(container.querySelector("iframe")).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [requestedUrl, init] = fetchSpy.mock.calls[0];
    expect(requestedUrl).toBe("api/file/raw?ws=w1&path=big.html");
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    resolveText("<html><head></head><body>complete document</body></html>");
    await waitFor(() => expect(container.querySelector("iframe.file-html-frame")).not.toBeNull());
    const frame = container.querySelector("iframe.file-html-frame")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toContain("complete document");
    expect(frame.getAttribute("srcdoc")).toContain(HTML_PREVIEW_CSP);
  });

  it("shows an error alert and Source fallback when fetching truncated HTML fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: false, status: 500, statusText: "Server Error" })),
    );
    const onShowSource = vi.fn();
    render(
      <HtmlPreview
        content="<html>partial"
        truncated={true}
        size={1024}
        rawUrl="api/file/raw?ws=w1&path=fail.html"
        title="fail.html"
        onShowSource={onShowSource}
      />,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Server Error");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(onShowSource).toHaveBeenCalledTimes(1);
  });

  it("refuses inline preview when truncated HTML reaches RAW_LIMIT and lets user switch to Source", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const onShowSource = vi.fn();
    const { container } = render(
      <HtmlPreview
        content="<html>partial"
        truncated={true}
        size={RAW_LIMIT}
        rawUrl="api/file/raw?ws=w1&path=huge.html"
        title="huge.html"
        onShowSource={onShowSource}
      />,
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Exceeds inline preview limit");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(onShowSource).toHaveBeenCalledTimes(1);
  });
});

describe("HTML preview and HD image zoom in FilesPanel", () => {
  let views: Record<string, FileView>;
  let rawText: Record<string, string>;

  beforeEach(() => {
    views = {};
    rawText = {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const parsed = new URL(url, "http://localhost/");
        const path = parsed.searchParams.get("path")!;
        if (parsed.pathname === "/api/file/raw") {
          const body = rawText[path];
          return Promise.resolve({
            ok: body !== undefined,
            status: body !== undefined ? 200 : 404,
            statusText: body !== undefined ? "OK" : "Not Found",
            text: () => Promise.resolve(body ?? ""),
          });
        }
        const v = views[path];
        return Promise.resolve({
          ok: !!v,
          status: v ? 200 : 404,
          statusText: v ? "OK" : "Not Found",
          json: () => Promise.resolve(v ?? { error: "Missing" }),
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens .html in Preview by default, toggles Source/Preview, and opens #L10 in Source", async () => {
    views = {
      "proto.html": {
        kind: "text",
        path: "/w/proto.html",
        size: 80,
        content: "<!doctype html><html><head></head><body><button>Go</button></body></html>",
        truncated: false,
      },
    };
    const { container, unmount } = render(
      <FilesPanel wsId="w1" target={{ path: "proto.html" }} roots={[]} />,
    );
    await waitFor(() => expect(container.querySelector("iframe.file-html-frame")).not.toBeNull());
    const frame = container.querySelector("iframe.file-html-frame")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toContain(HTML_PREVIEW_CSP);

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(container.querySelector(".code-view")).not.toBeNull();
    expect(container.querySelector("iframe.file-html-frame")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(container.querySelector("iframe.file-html-frame")).not.toBeNull();
    unmount();

    const atLine = render(
      <FilesPanel wsId="w1" target={{ path: "proto.html", line: 1 }} roots={[]} />,
    );
    await waitFor(() => expect(atLine.container.querySelector(".code-mark")).not.toBeNull());
    expect(atLine.container.querySelector("iframe.file-html-frame")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(atLine.container.querySelector("iframe.file-html-frame")).not.toBeNull();
  });

  it("toggles Fit and 1:1 HD zoom and shows natural dimensions", async () => {
    views = {
      "shot.png": { kind: "image", path: "/w/shot.png", size: 2048 },
    };
    const { container } = render(<FilesPanel wsId="w1" target={{ path: "shot.png" }} roots={[]} />);
    const img = await screen.findByAltText("/w/shot.png");
    const wrap = container.querySelector(".file-image")!;
    expect(wrap.getAttribute("data-zoom")).toBe("fit");

    Object.defineProperty(img, "naturalWidth", { value: 2560, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 1440, configurable: true });
    fireEvent.load(img);
    expect(container.querySelector(".file-image-dims")?.textContent).toBe("2560 × 1440");

    fireEvent.click(screen.getByRole("button", { name: "1:1" }));
    expect(wrap.getAttribute("data-zoom")).toBe("actual");
    expect(screen.getByRole("button", { name: "Fit" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(img);
    expect(wrap.getAttribute("data-zoom")).toBe("fit");
    expect(screen.getByRole("button", { name: "1:1" }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("HTML preview and HD image zoom in PreviewPanes (FileExplorer)", () => {
  let views: Record<string, FileView>;
  let rawText: Record<string, string>;

  beforeEach(() => {
    views = {};
    rawText = {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const parsed = new URL(url, "http://localhost/");
        const path = parsed.searchParams.get("path")!;
        if (parsed.pathname === "/api/file/raw") {
          const body = rawText[path];
          return Promise.resolve({
            ok: body !== undefined,
            status: body !== undefined ? 200 : 404,
            statusText: body !== undefined ? "OK" : "Not Found",
            text: () => Promise.resolve(body ?? ""),
          });
        }
        const v = views[path];
        return Promise.resolve({
          ok: !!v,
          status: v ? 200 : 404,
          statusText: v ? "OK" : "Not Found",
          json: () => Promise.resolve(v ?? { error: "Missing" }),
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens .htm in Preview with Wrap hidden, toggles Source/Preview, and opens #L10 in Source", async () => {
    views = {
      "/w": {
        kind: "dir",
        path: "/w",
        truncated: false,
        entries: [{ name: "yoke.htm", dir: false, size: 120 }],
      },
      "/w/yoke.htm": {
        kind: "text",
        path: "/w/yoke.htm",
        size: 120,
        content: "<html><head></head><body><p>truncated",
        truncated: true,
      },
    };
    rawText = {
      "/w/yoke.htm": "<html><head></head><body><p>full html</p></body></html>",
    };

    const { container, unmount } = render(
      <FileExplorer
        owner="w1"
        hostId="local"
        cwd="/w"
        target={{ path: "/w/yoke.htm" }}
        previewOnly
        onOpen={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    await waitFor(() => expect(container.querySelector("iframe.file-html-frame")).not.toBeNull());
    const frame = container.querySelector("iframe.file-html-frame")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toContain("full html");
    expect(frame.getAttribute("srcdoc")).toContain(HTML_PREVIEW_CSP);
    expect(screen.queryByRole("button", { name: "Wrap" })).toBeNull();
    expect(container.textContent).not.toContain("Showing the first");

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.getByRole("button", { name: "Wrap" })).toBeTruthy();
    expect(container.textContent).toContain("Showing the first");
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.queryByRole("button", { name: "Wrap" })).toBeNull();
    unmount();

    const atLine = render(
      <FileExplorer
        owner="w1"
        hostId="local"
        cwd="/w"
        target={{ path: "/w/yoke.htm", line: 10 }}
        previewOnly
        onOpen={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    await waitFor(() => expect(atLine.container.querySelector(".code-view")).not.toBeNull());
    expect(screen.getByRole("button", { name: "Wrap" })).toBeTruthy();
    expect(atLine.container.querySelector("iframe.file-html-frame")).toBeNull();
  });

  it("toggles Fit and 1:1 HD zoom in ImageFile", async () => {
    views = {
      "/w/ui.png": { kind: "image", path: "/w/ui.png", size: 4096 },
    };
    const { container } = render(
      <FileExplorer
        owner="w1"
        hostId="local"
        cwd="/w"
        target={{ path: "/w/ui.png" }}
        previewOnly
        onOpen={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    const img = await screen.findByAltText("/w/ui.png");
    const wrap = container.querySelector(".file-image")!;
    expect(wrap.getAttribute("data-zoom")).toBe("fit");

    Object.defineProperty(img, "naturalWidth", { value: 3840, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 2160, configurable: true });
    fireEvent.load(img);
    expect(container.querySelector(".file-image-dims")?.textContent).toBe("3840 × 2160");

    fireEvent.click(screen.getByRole("button", { name: "1:1" }));
    expect(wrap.getAttribute("data-zoom")).toBe("actual");
    fireEvent.click(img);
    expect(wrap.getAttribute("data-zoom")).toBe("fit");
  });

  it("rewrites relative HTML/CSS assets to blob URLs, skips external assets, and opens relative links", async () => {
    const createdBlobs: Blob[] = [];
    const revoked: string[] = [];
    const createSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((obj: Blob | MediaSource) => {
        if (obj instanceof Blob) createdBlobs.push(obj);
        return `blob:preview/${createdBlobs.length}`;
      });
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });

    const rawBytes: Record<string, string> = {
      "/w/demo/style.css": "body { background: url('../assets/bg.png'); }",
      "/w/assets/bg.png": "PNGDATA",
      "/w/demo/app.js": "console.log('hi');",
      "/w/demo/shot.png": "SHOTDATA",
    };
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        requested.push(url);
        const parsed = new URL(url, "http://localhost/");
        const reqPath = parsed.searchParams.get("path")!;
        if (parsed.pathname === "/api/file/raw") {
          const body = rawBytes[reqPath];
          const encoded = new TextEncoder().encode(body ?? "");
          return Promise.resolve({
            ok: body !== undefined,
            status: body !== undefined ? 200 : 404,
            statusText: body !== undefined ? "OK" : "Not Found",
            arrayBuffer: () => Promise.resolve(encoded.buffer.slice(0)),
            text: () => Promise.resolve(body ?? ""),
          });
        }
        return Promise.resolve({
          ok: reqPath === "/w/demo/index.html",
          status: reqPath === "/w/demo/index.html" ? 200 : 404,
          statusText: "OK",
          json: () =>
            Promise.resolve({
              kind: "text",
              path: "/w/demo/index.html",
              size: 240,
              truncated: false,
              content:
                '<!doctype html><html><head><link rel="stylesheet" href="./style.css"><script src="./app.js"></script><script src="https://evil.example/x.js"></script></head><body><img src="./shot.png"><a href="./other.html">Next</a></body></html>',
            }),
        });
      }),
    );

    const onOpen = vi.fn();
    try {
      const { container, unmount } = render(
        <FileExplorer
          owner="w1"
          hostId="local"
          cwd="/w"
          target={{ path: "/w/demo/index.html" }}
          previewOnly
          onOpen={onOpen}
          onNotify={vi.fn()}
        />,
      );
      await waitFor(() => expect(container.querySelector("iframe.file-html-frame")).not.toBeNull());
      const frame = container.querySelector("iframe.file-html-frame") as HTMLIFrameElement;
      const srcdoc = frame.getAttribute("srcdoc") ?? "";
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(srcdoc).toContain("blob:preview/");
      expect(srcdoc).not.toContain('href="./style.css"');
      expect(srcdoc).not.toContain('src="./app.js"');
      expect(srcdoc).not.toContain('src="./shot.png"');
      expect(requested.some((u) => u.includes("evil.example"))).toBe(false);
      expect(requested.some((u) => u.includes(encodeURIComponent("/w/assets/bg.png")))).toBe(true);

      const tokenMatch =
        /yoke-html-preview-link",token:t,href:h\},"[\*]"\);\},false\);\}\)\(("[^"]+")\)/.exec(
          srcdoc,
        );
      const bridgeToken = tokenMatch ? (JSON.parse(tokenMatch[1]) as string) : undefined;
      expect(bridgeToken).toBeTruthy();

      const fakeWin = {} as Window;
      Object.defineProperty(frame, "contentWindow", { value: fakeWin, configurable: true });
      // Reject wrong token and external links.
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeWin,
          data: { type: "yoke-html-preview-link", token: "wrong", href: "./other.html" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeWin,
          data: {
            type: "yoke-html-preview-link",
            token: bridgeToken,
            href: "https://evil.example",
          },
        }),
      );
      expect(onOpen).not.toHaveBeenCalled();

      // Accept valid relative link from this iframe.
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeWin,
          data: { type: "yoke-html-preview-link", token: bridgeToken, href: "./other.html#L12" },
        }),
      );
      expect(onOpen).toHaveBeenCalledWith({ path: "/w/demo/other.html", line: 12 });

      unmount();
      expect(revoked.length).toBe(createdBlobs.length);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it("renders clickable candidate file rows on 404 in FileExplorer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 404,
          statusText: "Not Found",
          json: () =>
            Promise.resolve({
              error: "File not found",
              candidates: ["packages/a/service.rs", "packages/b/service.rs"],
            }),
        }),
      ),
    );
    const onOpen = vi.fn();
    render(
      <FileExplorer
        owner="w1"
        hostId="local"
        cwd="/w"
        target={{ path: "service.rs" }}
        previewOnly
        onOpen={onOpen}
        onNotify={vi.fn()}
      />,
    );
    expect(await screen.findByText("Matching files")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "packages/b/service.rs" }));
    expect(onOpen).toHaveBeenCalledWith({ path: "packages/b/service.rs" });
  });
});
