import { useEffect, useRef, useState } from "react";
import { Hash } from "fast-sha256";
import type { TransferRequest, TransferReply } from "../../../service/src/protocol/transfer";
import { peerTransfer } from "./peer-transfer";
import type { Route } from "../../../service/src/transport/route";
import { recordTransfer } from "../state/peerStatus";
import { formatSize } from "../format";
import { Icon } from "./Icon";

const chunkSize = 256 * 1024;
const blobLimit = 128 * 1024 * 1024;
type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
type Progress = { offset: number; size: number; name: string; route?: Route; finishing?: boolean };

function encode(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function digest(hash: Hash) {
  return Array.from(hash.digest(), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function saveBlob(parts: BlobPart[], name: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}

async function transfer(
  ws: string,
  path: string,
  file: File | undefined,
  signal: AbortSignal,
  progress: (value: Progress) => void,
) {
  const name = file?.name ?? path.split("/").at(-1)!;
  const url = "api/transfer?ws=" + encodeURIComponent(ws);
  async function call<T extends TransferRequest>(request: T) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      mode: "same-origin",
      body: JSON.stringify(request),
      signal: request.op === "cancel" || request.op === "commit" ? undefined : signal,
    });
    const body = (await res.json()) as TransferReply & { error?: string };
    if (!res.ok) throw Error(body.error ?? res.statusText);
    if (body.op !== request.op) throw Error("Unexpected transfer response");
    return body as Extract<TransferReply, { op: T["op"] }>;
  }
  let id: string | undefined;
  let peer: ReturnType<typeof peerTransfer> | undefined;
  let route: Route | undefined;
  let current = 0;
  let started = 0;
  function connect(handle: { id: string; rtc?: boolean }, size: number) {
    started = performance.now();
    if (size && handle.rtc && typeof RTCPeerConnection !== "undefined")
      peer = peerTransfer(url, handle.id, signal, (next) => {
        route = next;
        progress({ offset: current, size, name, route });
      });
  }
  let output: FileSystemWritableFileStream | undefined;
  const hash = new Hash();
  try {
    if (file) {
      const size = file.size;
      const created = await call({ op: "create", dir: path, name, size });
      id = created.id;
      connect(created, size);
      for (let offset = 0; offset < size;) {
        signal.throwIfAborted();
        const next = Math.min(offset + chunkSize, size);
        const bytes = new Uint8Array(await file.slice(offset, next).arrayBuffer());
        if (bytes.length !== next - offset) throw Error("Incomplete file read");
        hash.update(bytes);
        const written = peer
          ? await peer.write(offset, bytes)
          : await call({ op: "write", id, offset, data: encode(bytes) });
        if (written.offset !== next) throw Error("Unexpected upload offset");
        current = offset = next;
        progress({ offset, size, name, route });
      }
      signal.throwIfAborted();
      progress({ offset: size, size, name, finishing: true });
      const sha256 = digest(hash);
      const saved = await call({ op: "commit", id, sha256 });
      if (
        saved.size !== size ||
        saved.sha256 !== sha256 ||
        saved.path !== (path === "." ? name : path + "/" + name)
      )
        throw Error("Invalid upload receipt");
    } else {
      const browser = window as Window & { showSaveFilePicker?: SavePicker };
      const destination = await browser.showSaveFilePicker?.({ suggestedName: name });
      signal.throwIfAborted();
      const opened = await call({ op: "open", path });
      id = opened.id;
      const size = opened.size;
      if (!Number.isSafeInteger(size) || size < 0) throw Error("Invalid file size");
      if (!destination && size > blobLimit)
        throw Error(
          "Downloads over 128 MiB require a browser with streaming file saves over HTTPS or localhost.",
        );
      signal.throwIfAborted();
      output = await destination?.createWritable();
      connect(opened, size);
      const parts: BlobPart[] = [];
      let offset = 0;
      do {
        signal.throwIfAborted();
        const block = peer
          ? await peer.read(offset, Math.min(chunkSize, size - offset))
          : await call({ op: "read", id, offset });
        const bytes =
          typeof block.data === "string"
            ? Uint8Array.from(atob(block.data), (c) => c.charCodeAt(0))
            : new Uint8Array(block.data);
        if (bytes.length !== Math.min(size - offset, chunkSize)) throw Error("Incomplete download");
        hash.update(bytes);
        offset += bytes.length;
        if (offset === size && block.sha256 !== digest(hash))
          throw Error("Download checksum mismatch");
        if (output) await output.write(bytes);
        else parts.push(bytes);
        current = offset;
        progress({ offset, size, name, route });
      } while (offset < size);
      signal.throwIfAborted();
      progress({ offset, size, name, finishing: true });
      if (output) await output.close();
      else saveBlob(parts, name);
      output = undefined;
      if (peer) void call({ op: "cancel", id }).catch(() => undefined);
    }
    recordTransfer(ws, {
      at: Date.now(),
      direction: file ? "Upload" : "Download",
      route: route ?? "server",
      size: current,
      duration: Math.max(1, performance.now() - started),
      rtt: route ? await peer?.roundTrip(route) : undefined,
    });
    id = undefined;
  } catch (error) {
    if (
      peer &&
      !signal.aborted &&
      !(error instanceof DOMException && error.name === "AbortError")
    ) {
      recordTransfer(ws, {
        at: Date.now(),
        failure:
          error instanceof Error &&
          error.message === "Direct connection failed. TURN is not configured."
            ? "turn"
            : route
              ? "incomplete"
              : "peer",
      });
    }
    throw error;
  } finally {
    peer?.close();
    if (output) await output.abort().catch(() => undefined);
    if (id) void call({ op: "cancel", id }).catch(() => undefined);
  }
}

export function DownloadAction(
  props: { href: string; download: string } | { onClick: () => void; disabled?: boolean },
) {
  const label = (
    <>
      <Icon name="download" />
      <span>Download</span>
    </>
  );
  const common = { className: "fp-btn fp-download", "aria-label": "Download" };
  return "href" in props ? (
    <a {...common} {...props} title="Download via Raw">
      {label}
    </a>
  ) : (
    <button {...common} {...props} title="Download file">
      {label}
    </button>
  );
}

export function FileTransfer({
  ws,
  path,
  folder,
  refresh,
}: {
  ws: string;
  path: string;
  folder: boolean;
  refresh: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  async function run(file?: File) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress({ offset: 0, size: file?.size ?? 0, name: file?.name ?? path.split("/").at(-1)! });
    setError("");
    try {
      await transfer(ws, path, file, controller.signal, setProgress);
      if (file && !controller.signal.aborted) refresh();
    } catch (e) {
      if (!controller.signal.aborted && !(e instanceof DOMException && e.name === "AbortError"))
        setError(
          e instanceof Error && e.message === "Unknown or expired transfer"
            ? "The file may have changed or the transfer expired. Reopen the file and try again."
            : e instanceof Error
              ? e.message
              : String(e),
        );
    } finally {
      active.current = null;
      setProgress(null);
    }
  }
  return (
    <>
      {folder && (
        <input
          type="file"
          hidden
          ref={input}
          aria-label="File to upload"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void run(file);
          }}
        />
      )}
      {folder ? (
        <button
          className="fp-btn"
          title="Upload to this folder"
          disabled={!!progress}
          onClick={() => input.current?.click()}
        >
          Upload
        </button>
      ) : (
        <DownloadAction disabled={!!progress} onClick={() => void run()} />
      )}
      {progress && (
        <div className="fp-transfer" role="status">
          <span title={progress.name}>
            {progress.route && (progress.route === "direct" ? "P2P \u00b7 " : "TURN \u00b7 ")}
            {progress.name}
          </span>
          <progress
            value={progress.offset}
            max={progress.size || 1}
            aria-label="Transferred bytes"
          />
          <span>
            {formatSize(progress.offset)} / {formatSize(progress.size)}
          </span>
          <button
            className="fp-btn"
            disabled={progress.finishing}
            onClick={() => active.current?.abort()}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="fp-transfer file-error">
          {error}
        </div>
      )}
    </>
  );
}
