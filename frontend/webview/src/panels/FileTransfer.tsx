import { useEffect, useRef, useState } from "react";
import { Hash } from "fast-sha256";
import type { TransferRequest, TransferReply } from "agent-team-wire/protocol/transfer";
import { RAW_LIMIT } from "agent-team-wire/protocol/files";
import { hasReadyPeer, peerClientHeaders, peerTransfer } from "./peer-transfer";
import type { ConnectionStatus, Route } from "agent-team-wire/transport/route";
import type { FileTarget } from "agent-team-wire/protocol/shares";
import { fileQuery } from "./file-target";
import { recordTransfer } from "../state/peerStatus";
import { formatSize } from "../format";
import { Icon } from "./Icon";

const chunkSize = 256 * 1024;
const blobLimit = 128 * 1024 * 1024;
type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
type TransferConnection = ConnectionStatus | "server";
type Progress = {
  offset: number;
  size?: number;
  name: string;
  connection?: TransferConnection;
  finishing?: boolean;
};

const connectionLabel: Record<TransferConnection, string> = {
  connecting: "Connecting",
  relaying: "Connecting via TURN",
  direct: "P2P connected",
  relay: "TURN connected",
  server: "Center relay",
};

const PEER_FALLBACK_COOLDOWN_MS = 60_000;
const peerCooldownByHost = new Map<string, number>();

function peerCooldownKey(ws: FileTarget, hostId?: string): string {
  if (hostId) return `host:${hostId}`;
  return typeof ws === "string" ? `ws:${ws}` : `device:${ws.device}`;
}

function isHostInPeerCooldown(ws: FileTarget, hostId?: string): boolean {
  const key = peerCooldownKey(ws, hostId);
  if (hasReadyPeer(ws, hostId)) {
    peerCooldownByHost.delete(key);
    return false;
  }
  const until = peerCooldownByHost.get(key) ?? 0;
  if (until > Date.now()) return true;
  if (until) peerCooldownByHost.delete(key);
  return false;
}

function markHostPeerCooldown(ws: FileTarget, hostId?: string): void {
  peerCooldownByHost.set(peerCooldownKey(ws, hostId), Date.now() + PEER_FALLBACK_COOLDOWN_MS);
}

function clearHostPeerCooldown(ws: FileTarget, hostId?: string): void {
  peerCooldownByHost.delete(peerCooldownKey(ws, hostId));
}

export function resetTransferPeerCooldowns(): void {
  peerCooldownByHost.clear();
}

function isRetryablePeerError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message === "WebRTC connection lost" ||
    error.message === "WebRTC channel lost" ||
    error.message === "WebRTC unavailable" ||
    error.message === "Direct connection failed. TURN is not configured." ||
    error.message === "TURN credentials unavailable" ||
    error.message === "Too many peer connections" ||
    error.message === "Peer link lost" ||
    error.message === "Peer negotiation failed" ||
    error.message === "Peer signaling unavailable"
  );
}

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

type Download = { size: number; raw: string };

async function downloadRaw(ws: FileTarget, download: Download, name: string, signal: AbortSignal) {
  const started = performance.now();
  const res = await fetch(download.raw, { mode: "same-origin", redirect: "error", signal });
  if (res.status === 413) throw Error("The file grew. Reopen it to download over P2P.");
  if (!res.ok) throw Error("Download failed. Check your connection and try again.");
  const blob = await res.blob();
  signal.throwIfAborted();
  if (blob.size !== download.size) throw Error("The file changed. Reopen it and try again.");
  saveBlob([blob], name);
  recordTransfer(ws, {
    at: Date.now(),
    direction: "Download",
    route: "server",
    size: blob.size,
    duration: Math.max(1, performance.now() - started),
  });
}

async function transfer(
  ws: FileTarget,
  hostId: string | undefined,
  path: string,
  file: File | undefined,
  signal: AbortSignal,
  progress: (value: Progress) => void,
) {
  const name = file?.name ?? path.split("/").at(-1)!;
  const url = "api/transfer?" + fileQuery(ws);
  async function call<T extends TransferRequest>(request: T) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...peerClientHeaders() },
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
  let connection: TransferConnection | undefined;
  let current = 0;
  let started = 0;
  function connect(handle: { id: string; rtc?: boolean }, size: number, allowPeer = true) {
    started = performance.now();
    route = undefined;
    peer?.close();
    peer = undefined;
    if (
      allowPeer &&
      size &&
      handle.rtc &&
      typeof RTCPeerConnection !== "undefined" &&
      !isHostInPeerCooldown(ws, hostId)
    ) {
      connection = "connecting";
      peer = peerTransfer(
        url,
        handle.id,
        signal,
        (next) => {
          connection = next;
          if (next === "direct" || next === "relay") route = next;
          progress({ offset: current, size, name, connection });
        },
        { ws, hostId },
      );
    } else {
      connection = "server";
    }
    progress({ offset: current, size, name, connection });
  }
  let output: FileSystemWritableFileStream | undefined;
  try {
    if (file) {
      const size = file.size;
      const runUpload = async (allowPeer: boolean) => {
        const hash = new Hash();
        const created = await call({ op: "create", dir: path, name, size });
        id = created.id;
        current = 0;
        connect(created, size, allowPeer);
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
          progress({ offset, size, name, connection });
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
      };
      try {
        await runUpload(true);
        if (peer) clearHostPeerCooldown(ws, hostId);
      } catch (error) {
        if (!peer || signal.aborted || !isRetryablePeerError(error)) throw error;
        markHostPeerCooldown(ws, hostId);
        peer.close();
        peer = undefined;
        const failedId = id;
        id = undefined;
        if (failedId) await call({ op: "cancel", id: failedId }).catch(() => undefined);
        await runUpload(false);
      }
    } else {
      const browser = window as Window & { showSaveFilePicker?: SavePicker };
      const destination = await browser.showSaveFilePicker?.({ suggestedName: name });
      signal.throwIfAborted();
      const runDownload = async (allowPeer: boolean) => {
        const hash = new Hash();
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
        current = 0;
        connect(opened, size, allowPeer);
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
          if (bytes.length !== Math.min(size - offset, chunkSize))
            throw Error("Incomplete download");
          hash.update(bytes);
          offset += bytes.length;
          if (offset === size && block.sha256 !== digest(hash))
            throw Error("Download checksum mismatch");
          if (output) await output.write(bytes);
          else parts.push(bytes);
          current = offset;
          progress({ offset, size, name, connection });
        } while (offset < size);
        signal.throwIfAborted();
        progress({ offset, size, name, finishing: true });
        if (output) await output.close();
        else saveBlob(parts, name);
        output = undefined;
        if (peer) void call({ op: "cancel", id }).catch(() => undefined);
      };
      try {
        await runDownload(true);
        if (peer) clearHostPeerCooldown(ws, hostId);
      } catch (error) {
        if (!peer || signal.aborted || !isRetryablePeerError(error)) throw error;
        markHostPeerCooldown(ws, hostId);
        peer.close();
        peer = undefined;
        if (output) {
          await output.abort().catch(() => undefined);
          output = undefined;
        }
        const failedId = id;
        id = undefined;
        if (failedId) await call({ op: "cancel", id: failedId }).catch(() => undefined);
        await runDownload(false);
      }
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

export function DownloadAction(props: { onClick: () => void; disabled?: boolean }) {
  return (
    <button className="fp-btn fp-download" aria-label="Download" title="Download file" {...props}>
      <Icon name="download" />
      <span>Download</span>
    </button>
  );
}

export function FileTransfer({
  ws,
  hostId,
  path,
  download,
  refresh,
}: {
  ws: FileTarget;
  hostId?: string;
  path: string;
  download?: Download;
  refresh: () => void;
}) {
  const folder = !download;
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!error || folder) return;
    const timeout = setTimeout(() => setError(""), 6000);
    return () => clearTimeout(timeout);
  }, [error, folder]);
  async function run(file?: File) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress({ offset: 0, name: file?.name ?? path.split("/").at(-1)! });
    setError("");
    try {
      if (download && !hasReadyPeer(ws, hostId) && download.size < RAW_LIMIT) {
        await downloadRaw(ws, download, path.split("/").at(-1)!, controller.signal);
        return;
      }
      await transfer(ws, hostId, path, file, controller.signal, setProgress);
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
  const size = progress?.size ?? 0;
  const showBytes =
    progress &&
    size > 0 &&
    (progress.offset > 0 ||
      (progress.connection !== "connecting" && progress.connection !== "relaying"));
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
            {progress.finishing
              ? "Finalizing · "
              : progress.connection
                ? connectionLabel[progress.connection] + " · "
                : !progress.size && "Preparing file · "}
            {progress.name}
          </span>
          {showBytes ? (
            <>
              <progress value={progress.offset} max={size} aria-label="Transferred bytes" />
              <span>
                {formatSize(progress.offset)} / {formatSize(size)}
              </span>
            </>
          ) : null}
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
        <div role="alert" className={folder ? "fp-transfer file-error" : "fp-toast"}>
          {error}
        </div>
      )}
    </>
  );
}
