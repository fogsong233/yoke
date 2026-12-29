import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { FileRoot } from "../src/core/file-target";
import { FilesPanel, type FileView } from "../src/panels/FilesPanel";
import type { TransferRequest } from "agent-team-wire/protocol/transfer";

const limit = 10 * 1024 * 1024;
const book: FileView = { kind: "binary", path: "D:\\repo\\docs\\book.bin", size: limit };

function panel(view: FileView, hostId?: string, roots: FileRoot[] = []) {
  const fetch = vi.fn((_url: string, options?: RequestInit) =>
    Promise.resolve(
      options?.method === "POST"
        ? Response.json({ error: "Device went offline" }, { status: 503 })
        : Response.json(view),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const ui = render(
    <FilesPanel wsId="other" hostId={hostId} target={{ path: view.path }} roots={roots} />,
  );
  return { ...ui, fetch, path: view.path };
}

function opened({ fetch, path }: ReturnType<typeof panel>, ws: string) {
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][0]).toBe("api/file?ws=other&path=" + encodeURIComponent(path));
  expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  expect(fetch.mock.calls[0][1]?.method).toBeUndefined();
  const [url, options] = fetch.mock.calls[1];
  expect(url).toBe("api/transfer?ws=" + encodeURIComponent(ws));
  expect(options).toMatchObject({ mode: "same-origin", method: "POST" });
  if (typeof options?.body !== "string") throw Error("Expected a JSON transfer request");
  return JSON.parse(options.body) as TransferRequest;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

it("opens the deepest worktree of the current device when another device owns the same paths", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const ui = panel({ ...book, path: "D:\\repo\\wt\\docs\\book.bin" }, "b", [
    { label: "A", path: "D:/repo/wt", wsId: "a#1", hostId: "a" },
    { label: "B", path: "D:/repo", wsId: "b#1", hostId: "b" },
    { label: "B worktree", path: "D:/repo/wt", wsId: "b-wt#1", hostId: "b" },
  ]);
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  expect((await ui.findByRole("alert")).textContent).toBe("Device went offline");
  expect(opened(ui, "b-wt#1")).toEqual({ op: "open", path: "docs/book.bin" });
});

it.each<[string, FileRoot[], string | undefined]>([
  [
    "only another device matches",
    [{ label: "A", path: "D:/repo/wt", wsId: "a#1", hostId: "a" }],
    "b",
  ],
  ["no roots are configured", [], undefined],
])(
  "reports the lost device once and keeps the preview device and full path when %s",
  async (_when, roots, hostId) => {
    vi.stubGlobal("RTCPeerConnection", class {});
    const ui = panel({ ...book, path: "D:/repo/wt/docs/book.bin" }, hostId, roots);
    fireEvent.click(await ui.findByRole("button", { name: "Download" }));
    expect((await ui.findByRole("alert")).textContent).toBe("Device went offline");
    expect(opened(ui, "other")).toEqual({ op: "open", path: "D:/repo/wt/docs/book.bin" });
  },
);

it.each([
  ["D:/repo", "D:/repo-old/Book.bin"],
  ["D:/repo", "E:/repo/Book.bin"],
])(
  "keeps the full path and preview device for a file outside the root %s boundary",
  async (root, path) => {
    vi.stubGlobal("RTCPeerConnection", class {});
    const ui = panel({ ...book, path }, undefined, [{ label: "repo", path: root, wsId: "repo#1" }]);
    fireEvent.click(await ui.findByRole("button", { name: "Download" }));
    expect((await ui.findByRole("alert")).textContent).toBe("Device went offline");
    expect(opened(ui, "other")).toEqual({ op: "open", path });
  },
);
