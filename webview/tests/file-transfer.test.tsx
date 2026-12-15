import { createHash } from "node:crypto";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { latestTransfer } from "../src/state/peerStatus";
import * as webRtc from "../src/panels/peer-transfer";
import { FilesPanel, type FileView } from "../src/panels/FilesPanel";
import type { TransferRequest } from "../../service/src/protocol/transfer";
import styles from "../src/styles.css?raw";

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

function panel(
  view: FileView,
  respond: (request: TransferRequest, signal?: AbortSignal | null) => unknown,
  hostId?: string,
) {
  const requests: TransferRequest[] = [];
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (!options) return Response.json(view);
    expect(url).toBe("api/transfer?ws=work%231");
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
      roots={[{ label: "work", path: "C:/work", wsId: "work#1" }]}
    />,
  );
  return { ...ui, requests, fetch };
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

it.each(["one-dark", "bloom"])(
  "uploads chunks to the current folder in narrow %s panels and refreshes",
  async (theme) => {
    document.documentElement.dataset.theme = theme;
    vi.stubGlobal("innerWidth", 320);
    expect(styles).toMatch(/\.fp-bar \{[^}]*flex-wrap: wrap/);
    expect(styles).toMatch(/\.fp-transfer \{[^}]*min-width: 0/);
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
    await waitFor(() => expect(ui.fetch.mock.calls.filter(([, init]) => !init)).toHaveLength(2));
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
    const link = await ui.findByRole("link", { name: "Download" });
    expect(link.getAttribute("download")).toBe("照片 #1.png");
    expect(link.getAttribute("href")).toBe(ui.getByText("Raw").getAttribute("href"));
    expect(link.getAttribute("href")).toBe(
      "api/file/raw?ws=other&path=" + encodeURIComponent(path),
    );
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

it.each([
  ["device", false],
  ["local", true],
] as const)(
  "only applies the remote Raw size cap outside transfer roots on %s",
  async (hostId, available) => {
    const ui = panel(
      { kind: "binary", path: "/outside/file", size: 50 * 1024 * 1024 + 1 },
      () => {},
      hostId,
    );
    await ui.findByText("Raw");
    expect(!!ui.queryByRole("link", { name: "Download" })).toBe(available);
    if (!available) expect(ui.getByText(/limited to 50 MiB/)).toBeTruthy();
  },
);

it("streams and verifies inbox files while leaving Raw and image preview intact", async () => {
  const output = stream();
  const ui = panel(image, (q) =>
    q.op === "open" ? { op: "open", id, size: 3 } : { op: "read", data: "AID/", sha256: sha(data) },
  );
  const action = await ui.findByRole("button", { name: "Download" });
  expect(action.matches(".fp-download")).toBe(true);
  expect(action.querySelector("svg")).toBeTruthy();
  expect(styles).toMatch(/\.fp-download \{[^}]*position: absolute;[^}]*right: 16px;[^}]*bottom:/);
  fireEvent.click(action);
  await waitFor(() => expect(output.close).toHaveBeenCalledOnce());
  expect(ui.requests).toEqual([
    { op: "open", path: ".agent-team/inbox/" + id + "/image.png" },
    { op: "read", id, offset: 0 },
  ]);
  expect(output.write).toHaveBeenCalledWith(data);
  expect(ui.getByText("Raw").getAttribute("href")).toBe(ui.getByRole("img").getAttribute("src"));
  expect(ui.getByText("Raw").getAttribute("href")).toMatch(/^api\/file\/raw\?/);
});

it("aborts a mismatched download before publishing any file", async () => {
  const previous = latestTransfer("work#1");
  const output = stream();
  const ui = panel(image, (q) =>
    q.op === "open"
      ? { op: "open", id, size: 3 }
      : { op: q.op, data: "AID/", sha256: "0".repeat(64) },
  );
  fireEvent.click(await ui.findByText("Download"));
  await ui.findByText(/checksum mismatch/);
  expect(output.close).not.toHaveBeenCalled();
  expect(latestTransfer("work#1")).toBe(previous);
  expect(output.abort).toHaveBeenCalledOnce();
  expect(ui.requests.at(-1)).toEqual({ op: "cancel", id });
});

it.each(["read", "write"])("cancels pending %s and releases both ends", async (op) => {
  const output = stream();
  const ui = panel(op === "read" ? image : dir, (q, signal) => {
    if (q.op === op)
      return new Promise((_, reject) =>
        signal!.addEventListener("abort", () => reject(Error("cancel"))),
      );
    return { op: q.op, id, size: 3 };
  });
  if (op === "read") fireEvent.click(await ui.findByText("Download"));
  else
    fireEvent.change(await ui.findByLabelText("File to upload"), {
      target: { files: [new File([data], "x")] },
    });
  await waitFor(() => expect(ui.requests.at(-1)?.op).toBe(op));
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
    vi.stubGlobal("RTCPeerConnection", class {});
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
    fireEvent.click(await ui.findByText("Download"));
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

it("replaces the previous route when direct negotiation fails without TURN", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const output = stream();
  vi.spyOn(webRtc, "peerTransfer").mockReturnValue({
    close: vi.fn(),
    roundTrip: vi.fn(),
    write: vi.fn(),
    read: () => Promise.reject(Error("Direct connection failed. TURN is not configured.")),
  });
  const ui = panel(image, (q) =>
    q.op === "open" ? { op: q.op, id, size: data.length, rtc: true } : { op: q.op },
  );
  fireEvent.click(await ui.findByText("Download"));
  await ui.findByText(/Direct connection failed/);
  expect(latestTransfer("work#1")).toMatchObject({ failure: "turn" });
  expect(output.abort).toHaveBeenCalledOnce();
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
});

it("uses a Blob for an empty download without a save picker", async () => {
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
  const ui = panel(image, (q) => ({ op: q.op, id, size: 128 * 1024 * 1024 + 1 }));
  fireEvent.click(await ui.findByText("Download"));
  await ui.findByText(/128 MiB/);
  expect(ui.requests.map((q) => q.op)).toEqual(["open", "cancel"]);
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
