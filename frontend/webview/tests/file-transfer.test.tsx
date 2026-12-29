import { LinkLost, PeerFailure } from "agent-team-wire/transport/route";
import { createHash } from "node:crypto";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { latestTransfer } from "../src/state/peerStatus";
import * as webRtc from "../src/transport/peer-transfer";
import { resetTransferPeerCooldowns } from "../src/transfer/file-transfer";
import * as pool from "../src/transport/browser-peer-pool";
import { FilesPanel, type FileView } from "../src/panels/FilesPanel";
import type { TransferRequest } from "agent-team-wire/protocol/transfer";

const id = "cd32e532-b5d6-4a80-88d0-0edcb235e2d6";
const dir: FileView = { kind: "dir", path: "C:\\work\\docs", entries: [], truncated: false };
const image: FileView = {
  kind: "image",
  path: "C:\\work\\.agent-team\\inbox\\" + id + "\\image.png",
  size: 3,
};
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const data = Uint8Array.of(0, 128, 255);
const chunk = 256 * 1024;
const limit = 10 * 1024 * 1024;
const book = { ...image, kind: "binary" as const, size: limit };

function panel(
  view: FileView,
  respond: (request: TransferRequest, signal?: AbortSignal | null) => unknown,
  hostId?: string,
  root = "C:/work",
  owner = "work#1",
) {
  const requests: TransferRequest[] = [];
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (!options || url.startsWith("api/file?")) return Response.json(view);
    if (url.startsWith("api/file/raw?")) return new Response(data);
    expect(url).toBe("api/transfer?ws=" + encodeURIComponent(owner));
    expect(options).toMatchObject({
      mode: "same-origin",
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (typeof options.body !== "string") throw Error("Expected JSON");
    const request = JSON.parse(options.body) as TransferRequest;
    requests.push(request);
    const body: unknown = await respond(request, options.signal);
    return body instanceof Response ? body : Response.json(body);
  });
  vi.stubGlobal("fetch", fetch);
  const ui = render(
    <FilesPanel
      wsId="other"
      hostId={hostId}
      target={{ path: view.path }}
      roots={[{ label: "work", path: root, wsId: "work#1" }]}
    />,
  );
  return { ...ui, requests, fetch };
}

it.each([
  ["D:\\Project", "d:\\Project\\Book.bin", true],
  ["\\\\nas\\share\\Project", "\\\\nas\\share\\Project\\Book.bin", true],
  ["/Project", "/project/Book.bin", false],
])("checks the workspace root for %s and %s", async (root, path, allowed) => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const ui = panel(
    { ...book, path },
    () => Response.json({ error: "stopped" }, { status: 400 }),
    undefined,
    root,
    allowed ? "work#1" : "other",
  );
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  await ui.findByRole("alert");
  expect(ui.requests).toEqual([{ op: "open", path: allowed ? "Book.bin" : path }]);
});

function connected() {
  vi.stubGlobal("RTCPeerConnection", class {});
  return vi.spyOn(pool, "hasReadyPeer").mockReturnValue(true);
}

function peerRead(checksum = sha(data)) {
  connected();
  const read = vi.fn(() => Promise.resolve({ offset: 0, data, sha256: checksum }));
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    close: vi.fn(),
    roundTrip: vi.fn(),
    write: vi.fn(),
    read,
  });
  return read;
}

function stream() {
  const output = {
    write: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  vi.stubGlobal(
    "showSaveFilePicker",
    vi.fn(() => Promise.resolve({ createWritable: () => Promise.resolve(output) })),
  );
  return output;
}

it("continues at the first unconfirmed download byte after a lost peer window and HTTP response", async () => {
  connected();
  const output = stream();
  const bytes = new Uint8Array(chunk * 4 + 3).fill(91);
  const read = vi.fn((offset: number, count: number) => {
    if (offset) return Promise.reject(new PeerFailure("channel_lost", "Channel unavailable"));
    return Promise.resolve({
      offset,
      data: bytes.slice(offset, offset + count),
      sha256: undefined,
    });
  });
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    read,
    write: vi.fn(),
    close: vi.fn(),
    roundTrip: vi.fn(),
  });
  let first = true;
  const ui = panel({ ...book, size: bytes.length }, (q) => {
    if (q.op === "open")
      return { op: "open", id, size: bytes.length, rtc: true, transferWindow: 4 };
    if (q.op === "read") {
      if (first) {
        first = false;
        throw new TypeError("Network offline");
      }
      return {
        op: "read",
        data: Buffer.from(bytes.subarray(q.offset)).toString("base64"),
        sha256: sha(bytes),
      };
    }
    return { op: "cancel" };
  });
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce(), { timeout: 3000 });
  expect(read.mock.calls).toEqual([
    [0, 4 * chunk],
    [4 * chunk, 3],
  ]);
  expect(output.abort).not.toHaveBeenCalled();
  expect(output.write).toHaveBeenCalledTimes(2);
  expect(ui.requests.filter((q) => q.op === "open")).toHaveLength(1);
  expect(ui.requests.filter((q) => q.op === "read")).toEqual(
    Array(2).fill({ op: "read", id, offset: chunk * 4, resume: true }),
  );
});

it("does not resume an expired read when the HTTP error body is interrupted", async () => {
  const ui = panel(book, ({ op }) => {
    if (op === "open") return { op, id, size: 10, transferWindow: 4 };
    if (op === "cancel") return { op };
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("Interrupted body"));
        },
      }),
      { status: 410 },
    );
  });
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  expect((await ui.findByRole("alert")).textContent).toContain("Reopen the file");
  expect(ui.requests.map(({ op }) => op)).toEqual(["open", "read", "cancel"]);
});

it("keeps the same writer and hash when a peer upload falls back after a confirmed window", async () => {
  connected();
  const bytes = new Uint8Array(chunk * 4 + 3).fill(55);
  const write = vi.fn((offset: number, data: Uint8Array) => {
    if (offset) return Promise.reject(new LinkLost());
    return Promise.resolve({ offset: data.length });
  });
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    read: vi.fn(),
    write,
    close: vi.fn(),
    roundTrip: vi.fn(),
  });
  const ui = panel(dir, (q) => {
    if (q.op === "create") return { op: q.op, id, rtc: true, transferWindow: 4 };
    if (q.op === "write") return { op: q.op, offset: bytes.length };
    if (q.op === "commit")
      return { op: q.op, path: "docs/file.bin", size: bytes.length, sha256: sha(bytes) };
  });
  const input = await ui.findByLabelText("File to upload");
  fireEvent.change(input, { target: { files: [new File([bytes], "file.bin")] } });
  await waitFor(() => expect(ui.requests.some((q) => q.op === "commit")).toBe(true));
  expect(write.mock.calls.map(([offset, bytes]) => [offset, bytes.length])).toEqual([
    [0, 4 * chunk],
    [4 * chunk, 3],
  ]);
  expect(ui.requests.slice(1)).toEqual([
    { op: "write", id, offset: chunk * 4, resume: true, data: "Nzc3" },
    { op: "commit", id, sha256: sha(bytes) },
  ]);
});

afterEach(() => {
  resetTransferPeerCooldowns();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

it.each(["dark", "light"])(
  "uploads chunks to the current folder in narrow %s panels and refreshes",
  async (theme) => {
    document.documentElement.dataset.theme = theme;
    vi.stubGlobal("innerWidth", 320);
    const bytes = new Uint8Array(chunk + 3);
    bytes.set(data, chunk);
    const name = "图 #5.sh";
    const ui = panel(dir, (q) => {
      switch (q.op) {
        case "create":
          return { op: q.op, id };
        case "write":
          return { op: q.op, offset: q.offset + atob(q.data).length };
        case "commit":
          return { op: q.op, path: "docs/" + name, size: bytes.length, sha256: sha(bytes) };
      }
    });
    const file = new File([bytes], name);
    const input = await ui.findByLabelText("File to upload");
    const click = vi.spyOn(input, "click").mockImplementation(() => {});
    fireEvent.click(ui.getByText("Upload"));
    expect(click).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(
        ui.fetch.mock.calls.filter(
          ([url, init]) => url.startsWith("api/file?") && init?.signal instanceof AbortSignal,
        ),
      ).toHaveLength(2),
    );
    expect(ui.requests).toEqual([
      { op: "create", name, size: bytes.length, dir: "docs" },
      {
        op: "write",
        id,
        offset: 0,
        data: Buffer.from(bytes.subarray(0, chunk)).toString("base64"),
      },
      { op: "write", id, offset: chunk, data: "AID/" },
      { op: "commit", id, sha256: sha(bytes) },
    ]);
  },
);

it.each(["C:\\work-old\\照片 #1.png", "\\\\nas\\share\\照片 #1.png", "/tmp/照片 #1.png"])(
  "keeps a mobile download action for previews outside the transfer roots %s",
  async (path) => {
    const ui = panel({ ...image, path }, () => {
      throw Error("unexpected transfer");
    });
    const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:raw");
    const link = await ui.findByRole("button", { name: "Download" });
    expect(ui.queryByText(/raw/i)).toBeNull();
    fireEvent.click(link);
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(saved.mock.contexts[0]).toMatchObject({ download: "照片 #1.png" });
    expect(ui.fetch.mock.calls[1][0]).toBe(
      "api/file/raw?ws=other&path=" + encodeURIComponent(path),
    );
    expect(ui.getByRole("img").getAttribute("src")).toBe(ui.fetch.mock.calls[1][0]);
    expect(link.matches(".fp-download")).toBe(true);
    expect(link.querySelector("svg")).toBeTruthy();
    expect(ui.queryByText("Upload")).toBeNull();
    expect(ui.requests).toEqual([]);
  },
);

it("downloads complete shared notes from the preview without a device or Raw", async () => {
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:note");
  const content = "计划 #1\n";
  const path = "notes/plan.md";
  const ui = panel(
    { kind: "text", path, ref: path, content, size: 9, truncated: false },
    () => {},
    "offline",
  );
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  expect(saved.mock.contexts[0]).toMatchObject({ download: "plan.md" });
  expect(await (url.mock.calls[0][0] as Blob).text()).toBe(content);
  expect(ui.requests).toEqual([]);
});

it.each(["device", "local"])(
  "downloads a large external file on %s via center relay when WebRTC is unavailable",
  async (hostId) => {
    const output = stream();
    const bytes = Uint8Array.of(9, 8, 7);
    const ui = panel(
      { ...book, path: "/outside/file", size: 50 * 1024 * 1024 + 1 },
      (q) =>
        q.op === "open"
          ? { op: "open", id, size: bytes.length }
          : { op: "read", data: Buffer.from(bytes).toString("base64"), sha256: sha(bytes) },
      hostId,
      "/project",
      "other",
    );
    fireEvent.click(await ui.findByRole("button", { name: "Download" }));
    await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
    expect(output.write).toHaveBeenCalledWith(bytes);
    expect(ui.queryByText(/raw/i)).toBeNull();
    expect(ui.requests).toEqual([
      { op: "open", path: "/outside/file" },
      { op: "read", id, offset: 0 },
    ]);
  },
);

it.each([
  ["D:\\Books\\A #1.pdf", "D:/Books/A #1.pdf"],
  ["/var/tmp/A #1.pdf", "/var/tmp/A #1.pdf"],
])("uses the preview device and a ready peer for %s", async (path, absolute) => {
  const output = stream();
  const read = peerRead();
  const ui = panel(
    { ...book, size: data.length, path },
    (q) => ({ op: q.op, id, size: data.length, rtc: true }),
    "device",
    "/project",
    "other",
  );
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
  expect(pool.hasReadyPeer).toHaveBeenCalledWith("other", "device");
  expect(ui.requests).toEqual([
    { op: "open", path: absolute },
    { op: "cancel", id },
  ]);
  expect(read).toHaveBeenCalledWith(0, data.length);
  expect(Reflect.get(window, "showSaveFilePicker")).toHaveBeenCalledWith({
    suggestedName: "A #1.pdf",
  });
  expect(ui.fetch.mock.calls.every(([url]) => !url.includes("file/raw"))).toBe(true);
});

it("streams and verifies inbox files over a ready peer while keeping image preview", async () => {
  const output = stream();
  const read = peerRead();
  const ui = panel(image, (q) => ({ op: q.op, id, size: 3, rtc: true }));
  const action = await ui.findByRole("button", { name: "Download" });
  expect(action.matches(".fp-download")).toBe(true);
  expect(action.querySelector("svg")).toBeTruthy();
  fireEvent.click(action);
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
  expect(ui.requests).toEqual([
    { op: "open", path: ".agent-team/inbox/" + id + "/image.png" },
    { op: "cancel", id },
  ]);
  expect(read).toHaveBeenCalledWith(0, 3);
  expect(output.write).toHaveBeenCalledWith(data);
  expect(ui.getByRole("img").getAttribute("src")).toBe(
    "api/file/raw?ws=other&path=" + encodeURIComponent(image.path),
  );
  expect(ui.queryByText("Raw")).toBeNull();
});

it("aborts a mismatched download before publishing any file", async () => {
  const output = stream();
  peerRead("0".repeat(64));
  const ui = panel(image, (q) => ({ op: q.op, id, size: 3, rtc: true }));
  fireEvent.click(await ui.findByText("Download"));
  await ui.findByText(/checksum mismatch/);
  expect(output.close).not.toHaveBeenCalled();
  expect(latestTransfer("work#1")).toMatchObject({ failure: "peer" });
  expect(output.abort).toHaveBeenCalledOnce();
  expect(ui.requests.at(-1)).toEqual({ op: "cancel", id });
});

it.each(["read", "write"])("cancels pending %s and releases both ends", async (op) => {
  const output = stream();
  const read = vi.fn();
  if (op === "read") {
    connected();
    vi.spyOn(webRtc, "peerTransfer").mockImplementation((_url, _id, signal, changed) => ({
      close: vi.fn(),
      roundTrip: vi.fn(),
      write: vi.fn(),
      read: () =>
        new Promise((_, reject) => {
          changed("direct");
          read();
          signal.addEventListener("abort", () => reject(Error("cancel")));
        }),
    }));
  }
  const ui = panel(op === "read" ? image : dir, (q, signal) => {
    if (q.op === op)
      return new Promise((_, reject) =>
        signal!.addEventListener("abort", () => reject(Error("cancel"))),
      );
    return { op: q.op, id, size: 3, rtc: op === "read" ? true : undefined };
  });
  if (op === "read") fireEvent.click(await ui.findByText("Download"));
  else
    fireEvent.change(await ui.findByLabelText("File to upload"), {
      target: { files: [new File([data], "x")] },
    });
  if (op === "read") await waitFor(() => expect(read).toHaveBeenCalledOnce());
  else await waitFor(() => expect(ui.requests.at(-1)?.op).toBe(op));
  expect(ui.getByRole("progressbar")).toBeTruthy();
  fireEvent.click(ui.getByText("Cancel"));
  await waitFor(() => expect(ui.requests.at(-1)).toEqual({ op: "cancel", id }));
  expect(ui.queryByRole("alert")).toBeNull();
  expect(ui.queryByRole("progressbar")).toBeNull();
  if (op === "read") expect(output.abort).toHaveBeenCalledOnce();
});

it.each(["direct", "relay"] as const)(
  "displays the active %s path and never posts file bytes to the center",
  async (route) => {
    const ready = connected().mockReturnValue(false);
    const output = stream();
    const close = vi.fn();
    let finish!: (block: { offset: number; data: Uint8Array; sha256: string }) => void;
    const received = new Promise<{ offset: number; data: Uint8Array; sha256: string }>(
      (resolve) => {
        finish = resolve;
      },
    );
    vi.spyOn(webRtc, "peerTransfer").mockImplementation((_url, _id, _signal, changed) => ({
      close,
      roundTrip: () => Promise.resolve(17),
      write: () => Promise.reject(Error("unexpected write")),
      read: () => {
        changed(route);
        return received;
      },
    }));
    const ui = panel(image, (q) =>
      q.op === "open" ? { op: q.op, id, size: data.length, rtc: true } : { op: q.op },
    );
    const action = await ui.findByText("Download");
    ready.mockReturnValue(true);
    fireEvent.click(action);
    expect(ready).toHaveBeenCalledWith("work#1", undefined);
    expect(await ui.findByText(route === "direct" ? /^P2P / : /^TURN /)).toBeTruthy();
    finish({ offset: 0, data, sha256: sha(data) });
    await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
    expect(output.write).toHaveBeenCalledWith(data);
    expect(close).toHaveBeenCalledOnce();
    expect(latestTransfer("work#1")).toMatchObject({
      route,
      size: 3,
      direction: "Download",
      rtt: 17,
    });
    expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
  },
);

it("shows file preparation, negotiation and bytes as separate stages", async () => {
  const output = stream();
  connected();
  let open!: (value: unknown) => void;
  let block!: (value: { offset: number; data: Uint8Array; sha256: string }) => void;
  let change!: Parameters<typeof webRtc.peerTransfer>[3];
  vi.spyOn(webRtc, "peerTransfer").mockImplementation((_url, _id, _signal, changed) => {
    change = changed;
    return {
      close: vi.fn(),
      roundTrip: () => Promise.resolve(undefined),
      write: () => Promise.reject(Error("unexpected write")),
      read: () =>
        new Promise((resolve) => {
          block = resolve;
        }),
    };
  });
  const ui = panel(image, (q) =>
    q.op === "open"
      ? new Promise((resolve) => {
          open = resolve;
        })
      : { op: q.op },
  );
  fireEvent.click(await ui.findByText("Download"));
  expect(await ui.findByText(/Preparing file/)).toBeTruthy();
  expect(ui.queryByRole("progressbar")).toBeNull();
  open({ op: "open", id, size: data.length, rtc: true });
  expect(await ui.findByText(/^Connecting ·/)).toBeTruthy();
  act(() => change("relaying"));
  expect(await ui.findByText(/^Connecting via TURN/)).toBeTruthy();
  expect(ui.queryByRole("progressbar")).toBeNull();
  act(() => change("relay"));
  expect(await ui.findByText(/^TURN connected/)).toBeTruthy();
  expect(ui.getByRole("progressbar").getAttribute("max")).toBe(String(data.length));
  block({ offset: 0, data, sha256: sha(data) });
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
});

it("falls back to center relay when direct negotiation fails without TURN and verifies checksum", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const output = stream();
  const bytes = Uint8Array.of(4, 5, 6);
  const peerReadFail = vi.fn(() =>
    Promise.reject(new PeerFailure("relay_unavailable", "TURN unavailable")),
  );
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    close: vi.fn(),
    roundTrip: vi.fn(),
    write: vi.fn(),
    read: peerReadFail,
  });
  const ui = panel(book, (q) =>
    q.op === "open"
      ? { op: q.op, id, size: bytes.length, rtc: true }
      : q.op === "read"
        ? { op: "read", data: Buffer.from(bytes).toString("base64"), sha256: sha(bytes) }
        : { op: q.op },
  );
  fireEvent.click(await ui.findByText("Download"));
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
  expect(output.abort).toHaveBeenCalledOnce();
  expect(output.write).toHaveBeenCalledWith(bytes);
  expect(ui.fetch.mock.calls.every(([url]) => !url.includes("file/raw"))).toBe(true);
  expect(latestTransfer("work#1")).toMatchObject({ route: "server", direction: "Download" });
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel", "open", "read"]);

  // A consecutive download skips WebRTC during the host cooldown window.
  ui.requests.length = 0;
  peerReadFail.mockClear();
  fireEvent.click(await ui.findByText("Download"));
  await waitFor(() => expect(output.close).toHaveBeenCalledTimes(2));
  expect(peerReadFail).not.toHaveBeenCalled();
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "read"]);
});

it("uses a Blob for an empty download without a save picker", async () => {
  connected();
  const url = vi.fn(() => "blob:download");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = url;
    },
  );
  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const ui = panel(image, (q) =>
    q.op === "open"
      ? { op: q.op, id, size: 0 }
      : { op: q.op, data: "", sha256: sha(new Uint8Array()) },
  );
  fireEvent.click(await ui.findByText("Download"));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(url).toHaveBeenCalledWith(expect.objectContaining({ size: 0 }));
  expect(ui.requests.at(-1)).toEqual({ op: "read", id, offset: 0 });
});

it("limits memory on browsers without a save picker", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const ui = panel(book, (q) => ({ op: q.op, id, size: 128 * 1024 * 1024 + 1 }));
  fireEvent.click(await ui.findByText("Download"));
  await ui.findByText(/128 MiB/);
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
});

it("uses a single immediate Raw download below 10 MB without a ready peer", async () => {
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:raw");
  const ready = connected();
  const peer = vi.spyOn(webRtc, "peerTransfer");
  const ui = panel({ ...book, size: 3 }, () => {});
  const button = await ui.findByRole("button", { name: "Download" });
  expect(ui.container.querySelectorAll(".fp-download")).toHaveLength(1);
  expect(ui.queryByText(/raw/i)).toBeNull();
  ready.mockReturnValue(false);
  fireEvent.click(button);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(ui.fetch.mock.calls[1][0]).toBe(
    "api/file/raw?ws=other&path=" + encodeURIComponent(book.path),
  );
  expect(ui.requests).toEqual([]);
  expect(peer).not.toHaveBeenCalled();
  expect(latestTransfer("work#1")).toMatchObject({
    direction: "Download",
    route: "server",
    size: 3,
  });
});

it("does not fetch an oversized image to preview it and downloads via center relay without RTC", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const output = stream();
  const bytes = Uint8Array.of(1, 2, 3);
  const ui = panel({ ...image, size: limit }, (q) =>
    q.op === "open"
      ? { op: q.op, id, size: bytes.length }
      : { op: "read", data: Buffer.from(bytes).toString("base64"), sha256: sha(bytes) },
  );
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  expect(ui.queryByRole("img")).toBeNull();
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
  expect(output.write).toHaveBeenCalledWith(bytes);
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "read"]);
  expect(ui.fetch.mock.calls.every(([url]) => !url.includes("file/raw"))).toBe(true);
});

it.each([
  ["inside", book, "work#1"],
  ["outside", { ...book, path: "/books/book.pdf" }, "other"],
] as const)(
  "negotiates a fresh relay %s the workspace at 10 MB, verifies every chunk and never downloads via HTTP",
  async (_where, view, owner) => {
    vi.stubGlobal("RTCPeerConnection", class {});
    const output = stream();
    const bytes = new Uint8Array(limit);
    const checksum = sha(bytes);
    const ui = panel(
      view,
      (q) => ({ op: q.op, id, size: limit, rtc: true }),
      undefined,
      undefined,
      owner,
    );
    vi.spyOn(webRtc, "peerTransfer").mockImplementation((_url, _id, _signal, changed) => ({
      close: vi.fn(),
      roundTrip: vi.fn(),
      write: vi.fn(),
      read: (offset, count) => {
        changed("relay");
        return Promise.resolve({
          offset,
          data: bytes.subarray(offset, offset + count),
          sha256: offset + count === limit ? checksum : undefined,
        });
      },
    }));
    fireEvent.click(await ui.findByRole("button", { name: "Download" }));
    await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
    expect(output.write).toHaveBeenCalledTimes(limit / chunk);
    expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
    expect(ui.fetch.mock.calls.every(([url]) => !url.includes("file/raw"))).toBe(true);
    expect(latestTransfer(owner)).toMatchObject({ route: "relay", size: limit });
  },
);

it("never saves a Raw size rejection as a file when the preview is stale", async () => {
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const ui = panel(image, () => {});
  const button = await ui.findByRole("button", { name: "Download" });
  ui.fetch.mockResolvedValueOnce(Response.json({ error: "too large" }, { status: 413 }));
  fireEvent.click(button);
  expect((await ui.findByRole("alert")).textContent).toMatch(/Reopen/);
  expect(saved).not.toHaveBeenCalled();
  expect(ui.requests).toEqual([]);
});

it.each([
  ["expired", "Handle gone", "Reopen the file"],
  ["checksum", "Unknown or expired transfer", "Unknown or expired transfer"],
])(
  "uses the transfer code %s for the reopen hint, independent of text",
  async (code, error, hint) => {
    const ui = panel(book, () => Response.json({ code, error }, { status: 410 }));
    fireEvent.click(await ui.findByRole("button", { name: "Download" }));
    expect((await ui.findByRole("alert")).textContent).toContain(hint);
    expect(ui.requests).toHaveLength(1);
  },
);

it("does not infer TURN failure from a matching display message", async () => {
  connected();
  const message = "Direct connection failed. TURN is not configured.";
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    close: vi.fn(),
    roundTrip: vi.fn(),
    write: vi.fn(),
    read: vi.fn().mockRejectedValue(new PeerFailure("denied", message)),
  });
  const ui = panel(book, (q) =>
    q.op === "open" ? { op: "open", id, size: 3, rtc: true } : { op: "cancel" },
  );
  fireEvent.click(await ui.findByRole("button", { name: "Download" }));
  expect((await ui.findByRole("alert")).textContent).toContain(message);
  expect(latestTransfer("work#1")).toMatchObject({ failure: "peer" });
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
});

it("shows a timed toast when a transfer fails", async () => {
  vi.stubGlobal("RTCPeerConnection", undefined);
  const ui = panel(book, () => Response.json({ error: "Access denied" }, { status: 403 }));
  const button = await ui.findByRole("button", { name: "Download" });
  vi.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ui.getByRole("alert").textContent).toContain("Access denied");
    act(() => {
      vi.advanceTimersByTime(6001);
    });
    expect(ui.queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("reports conflicts without issuing writes", async () => {
  const ui = panel({ ...dir, path: "C:\\work" }, () =>
    Response.json({ error: "File already exists" }, { status: 409 }),
  );
  fireEvent.change(await ui.findByLabelText("File to upload"), {
    target: { files: [new File([], "x")] },
  });
  await ui.findByText("File already exists");
  expect(ui.requests).toEqual([{ op: "create", dir: ".", name: "x", size: 0 }]);
});

it("keeps out-of-workspace previews read-only", async () => {
  const ui = panel({ ...dir, path: "C:\\work-old" }, () => {
    throw Error("unexpected transfer");
  });
  await ui.findByText("Empty folder");
  expect(ui.queryByText("Upload")).toBeNull();
  expect(ui.requests).toEqual([]);
});
