import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { FilesPanel, type FileView } from "../src/panels/FilesPanel";

const version = "593a87e1-7208-40bc-ab1c-ef95f878cde6";
const device = { device: "desk", share: "books", version };
const MiB = 1024 * 1024;

type Reply = FileView | { error: string; status: number };

describe("FilesPanel over a device share", () => {
  let views: Record<string, Reply>;
  let transferReply: (request: unknown, signal?: AbortSignal | null) => unknown;
  const calls: Array<{ url: string; body?: string }> = [];

  beforeEach(() => {
    views = {};
    transferReply = () => ({ op: "open" });
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, options?: RequestInit) => {
        calls.push({ url, body: typeof options?.body === "string" ? options.body : undefined });
        if (url.startsWith("api/transfer")) {
          const reply = transferReply(JSON.parse(options?.body as string), options?.signal);
          return Promise.resolve(reply instanceof Response ? reply : Response.json(reply));
        }
        const path = new URLSearchParams(url.split("?")[1]).get("path") ?? "";
        const v = views[path] ?? { error: "No such file or directory", status: 404 };
        const status = "status" in v ? v.status : 200;
        return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(v) });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const open = () => render(<FilesPanel device={device} />);
  const paths = () => calls.map((c) => new URLSearchParams(c.url.split("?")[1]).get("path"));

  it("keeps a preview with a file revision on its selected file", async () => {
    views["docs/summary.md"] = {
      kind: "text",
      path: "docs/summary.md",
      size: 31,
      content: "Study summary with `./guide.pdf`.",
      truncated: false,
    };
    const { container, findByText } = render(
      <FilesPanel device={{ ...device, revision: "a".repeat(64) }} initialPath="docs/summary.md" />,
    );
    const link = await findByText("./guide.pdf");
    fireEvent.click(link);
    const up = container.querySelector<HTMLButtonElement>('button[title="Parent folder"]')!;
    expect(up.disabled).toBe(true);
    fireEvent.click(up);
    expect(paths()).toEqual(["docs/summary.md"]);
  });

  it("lists the share's root, asking only for device, share and version", async () => {
    views = {
      ".": {
        kind: "dir",
        path: ".",
        truncated: false,
        entries: [
          { name: "docs", dir: true, size: 0 },
          { name: "README.md", dir: false, size: 2048 },
        ],
      },
    };
    const { container, getByText } = open();
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    const names = [...container.querySelectorAll(".dir-entry-name")].map((n) => n.textContent);
    expect(names).toEqual(["docs/", "README.md"]);
    expect(getByText("2.0 KB")).toBeTruthy();
    const params = new URLSearchParams(calls[0].url.split("?")[1]);
    expect([...params.keys()].sort()).toEqual(["device", "path", "share", "version"]);
    expect(params.get("device")).toBe("desk");
    expect(params.get("share")).toBe("books");
    expect(params.get("version")).toBe(version);
    expect(params.get("path")).toBe(".");
    expect(calls[0].url).not.toContain("ws=");
    // A device folder is read-only: no upload, no Changes, no raw fallback.
    expect(container.querySelector('[title="Upload to this folder"]')).toBeNull();
    expect(container.querySelector(".fp-toggle")).toBeNull();
    expect(calls.every((c) => !c.url.includes("raw"))).toBe(true);
  });

  it("enters a subfolder and keeps the nested path when opening a file", async () => {
    views = {
      ".": {
        kind: "dir",
        path: ".",
        truncated: false,
        entries: [{ name: "docs", dir: true, size: 0 }],
      },
      docs: {
        kind: "dir",
        path: "docs",
        truncated: false,
        entries: [{ name: "book.pdf", dir: false, size: 300 * MiB }],
      },
      "docs/book.pdf": { kind: "binary", path: "docs/book.pdf", size: 300 * MiB },
    };
    const { container } = open();
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    fireEvent.click(
      [...container.querySelectorAll(".dir-entry")].find((e) => e.textContent === "docs/")!,
    );
    await waitFor(() =>
      expect(container.querySelector(".dir-entry-name")?.textContent).toBe("book.pdf"),
    );
    expect(paths()).toEqual([".", "docs"]);
    fireEvent.click(container.querySelector(".dir-entry")!);
    await waitFor(() =>
      expect(container.textContent).toContain("PDF · 300.0 MB · Download to view"),
    );
    expect(paths()).toEqual([".", "docs", "docs/book.pdf"]);
    expect(calls.every((c) => !c.url.includes("ws="))).toBe(true);
  });

  it("returns to the parent folder from a subfolder", async () => {
    views = {
      ".": {
        kind: "dir",
        path: ".",
        truncated: false,
        entries: [{ name: "docs", dir: true, size: 0 }],
      },
      docs: { kind: "dir", path: "docs", truncated: false, entries: [] },
    };
    const { container } = open();
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    fireEvent.click(
      [...container.querySelectorAll(".dir-entry")].find((e) => e.textContent === "docs/")!,
    );
    await waitFor(() => expect(paths().at(-1)).toBe("docs"));
    fireEvent.click(container.querySelector('[title="Parent folder"]')!);
    await waitFor(() => expect(paths().at(-1)).toBe("."));
  });

  it("downloads a 300 MiB PDF through a device-scoped transfer", async () => {
    views = {
      ".": {
        kind: "dir",
        path: ".",
        truncated: false,
        entries: [{ name: "docs", dir: true, size: 0 }],
      },
      docs: {
        kind: "dir",
        path: "docs",
        truncated: false,
        entries: [{ name: "book.pdf", dir: false, size: 300 * MiB }],
      },
      "docs/book.pdf": { kind: "binary", path: "docs/book.pdf", size: 300 * MiB },
    };
    vi.stubGlobal("RTCPeerConnection", class {});
    transferReply = () => Response.json({ error: "read-only share" }, { status: 400 });
    const { container, findByRole } = open();
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    fireEvent.click(
      [...container.querySelectorAll(".dir-entry")].find((e) => e.textContent === "docs/")!,
    );
    await waitFor(() =>
      expect(container.querySelector(".dir-entry-name")?.textContent).toBe("book.pdf"),
    );
    fireEvent.click(container.querySelector(".dir-entry")!);
    await waitFor(() =>
      expect(container.textContent).toContain("PDF · 300.0 MB · Download to view"),
    );
    fireEvent.click(await findByRole("button", { name: "Download" }));
    expect((await findByRole("alert")).textContent).toContain("read-only share");
    const post = calls.find((c) => c.url.startsWith("api/transfer"));
    expect(post).toBeTruthy();
    const params = new URLSearchParams(post!.url.split("?")[1]);
    expect([...params.keys()].sort()).toEqual(["device", "share", "version"]);
    expect(params.get("device")).toBe("desk");
    expect(params.get("share")).toBe("books");
    expect(params.get("version")).toBe(version);
    expect(post!.url).not.toContain("ws=");
    expect(JSON.parse(post!.body!)).toEqual({ op: "open", path: "docs/book.pdf" });
    expect(calls.every((c) => !c.url.includes("raw"))).toBe(true);
  });

  it("reports a 503 without borrowing a workspace", async () => {
    views = {
      ".": {
        kind: "dir",
        path: ".",
        truncated: false,
        entries: [{ name: "report.pdf", dir: false, size: 2048 }],
      },
      "report.pdf": { error: "Service Unavailable", status: 503 },
    };
    const { container } = open();
    await waitFor(() => expect(container.querySelector(".dir-view")).not.toBeNull());
    fireEvent.click(container.querySelector(".dir-entry")!);
    await waitFor(() =>
      expect(container.querySelector(".file-error")?.textContent).toBe("Service Unavailable"),
    );
    expect(paths()).toEqual([".", "report.pdf"]);
    expect(calls.every((c) => !c.url.includes("ws="))).toBe(true);
  });
});
