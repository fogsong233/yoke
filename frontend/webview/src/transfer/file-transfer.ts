import { Hash } from "fast-sha256";
import type { TransferRequest, TransferReply } from "agent-team-wire/protocol/transfer";
import {
  CENTER,
  DIRECT,
  REOPEN,
  STOP,
  cooldownMs,
  maxWindow as transferWindow,
} from "agent-team-wire/kernel/bindings";
import { readEnd, resumeOffset, windowEnd } from "agent-team-wire/transfer/core";
import { startRoute, recoverRoute } from "agent-team-wire/transfer/routing";
import { kernel } from "agent-team-wire/kernel/runtime";
import { RAW_LIMIT } from "agent-team-wire/protocol/files";
import { hasReadyPeer, peerClientHeaders } from "../transport/browser-peer-pool";
import { peerTransfer } from "../transport/peer-transfer";
import { responseFailure } from "../transport/peer-http";
import { PeerFailure, type ConnectionStatus, type Route } from "agent-team-wire/transport/route";
import type { FileTarget } from "agent-team-wire/protocol/shares";
import { fileQuery } from "../core/file-target";
import { recordTransfer } from "../state/peerStatus";

const blobLimit = 128 * 1024 * 1024;
type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
export type TransferConnection = ConnectionStatus | "server" | "reconnecting";
export type Progress = {
  offset: number;
  size?: number;
  name: string;
  connection?: TransferConnection;
  finishing?: boolean;
};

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
  peerCooldownByHost.set(peerCooldownKey(ws, hostId), Date.now() + cooldownMs);
}

function clearHostPeerCooldown(ws: FileTarget, hostId?: string): void {
  peerCooldownByHost.delete(peerCooldownKey(ws, hostId));
}

export function resetTransferPeerCooldowns(): void {
  peerCooldownByHost.clear();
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

export type Download = { size: number; raw: string };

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

export async function transferFile(
  ws: FileTarget,
  hostId: string | undefined,
  path: string,
  file: File | undefined,
  signal: AbortSignal,
  progress: (value: Progress) => void,
  download?: Download,
) {
  if (download && !hasReadyPeer(ws, hostId) && download.size < RAW_LIMIT) {
    return downloadRaw(ws, download, path.split("/").at(-1)!, signal);
  }
  const name = file?.name ?? path.split("/").at(-1)!;
  const url = "api/transfer?" + fileQuery(ws);
  async function send<T extends TransferRequest>(request: T) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...peerClientHeaders() },
      mode: "same-origin",
      body: JSON.stringify(request),
      signal: request.op === "cancel" || request.op === "commit" ? undefined : signal,
    });
    if (!res.ok) throw await responseFailure(res, res.statusText);
    const body: unknown = await res.json();
    if (!body || typeof body !== "object" || !("op" in body))
      throw Error("Unexpected transfer response");
    if (body.op !== request.op) throw Error("Unexpected transfer response");
    return body as Extract<TransferReply, { op: T["op"] }>;
  }
  async function call<T extends TransferRequest>(request: T) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await send(request);
      } catch (error) {
        if (
          !("resume" in request && request.resume) ||
          !(error instanceof TypeError) ||
          kernel().retryDelay(attempt) === STOP
        )
          throw error;
        signal.throwIfAborted();
        progress({ offset: current, size: total, name, connection: "reconnecting" });
        await new Promise<void>((resolve) => {
          const resume = () => {
            clearTimeout(timer);
            window.removeEventListener("online", resume);
            signal.removeEventListener("abort", resume);
            resolve();
          };
          const timer = setTimeout(resume, kernel().retryDelay(attempt));
          window.addEventListener("online", resume);
          signal.addEventListener("abort", resume, { once: true });
        });
        signal.throwIfAborted();
      }
    }
  }
  let id: string | undefined;
  let peer: ReturnType<typeof peerTransfer> | undefined;
  let route: Route | undefined;
  let connection: TransferConnection | undefined;
  let current = 0;
  let total = 0;
  let started = 0;
  function fallback(error: unknown, resumable: boolean) {
    if (!peer || signal.aborted || recoverRoute(error, resumable) !== CENTER) throw error;
    markHostPeerCooldown(ws, hostId);
    peer.close();
    peer = route = undefined;
    connection = "server";
    progress({ offset: current, size: total, name, connection });
  }
  function connect(handle: { id: string; rtc?: boolean }, size: number, allowPeer = true) {
    total = size;
    started = performance.now();
    route = undefined;
    peer?.close();
    peer = undefined;
    const available = !!(allowPeer && handle.rtc && typeof RTCPeerConnection !== "undefined");
    const routePlan = startRoute(size, available, available && isHostInPeerCooldown(ws, hostId));
    if (routePlan === STOP) throw Error("Invalid file size");
    if (routePlan === DIRECT) {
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
        const resumable = resumeOffset(size, 0, created.transferWindow, transferWindow) >= 0;
        for (let offset = 0; offset < size;) {
          signal.throwIfAborted();
          const next = windowEnd(size, offset, peer && resumable ? transferWindow : 1);
          const bytes = new Uint8Array(await file.slice(offset, next).arrayBuffer());
          if (bytes.length !== next - offset) throw Error("Incomplete file read");
          let written;
          try {
            written = peer
              ? await peer.write(offset, bytes)
              : await call({
                  op: "write",
                  id,
                  offset,
                  data: encode(bytes),
                  ...(resumable && { resume: true as const }),
                });
          } catch (error) {
            fallback(error, resumable);
            continue;
          }
          if (written.offset !== next) throw Error("Unexpected upload offset");
          hash.update(bytes);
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
        if (!peer || signal.aborted || recoverRoute(error, false) !== REOPEN) throw error;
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
        const resumable = resumeOffset(size, 0, opened.transferWindow, transferWindow) >= 0;
        const parts: BlobPart[] = [];
        let offset = 0;
        do {
          signal.throwIfAborted();
          const width = peer && resumable ? transferWindow : 1;
          const count = windowEnd(size, offset, width) - offset;
          let block;
          try {
            block = peer
              ? await peer.read(offset, count)
              : await call({ op: "read", id, offset, ...(resumable && { resume: true as const }) });
          } catch (error) {
            fallback(error, resumable);
            continue;
          }
          const bytes =
            typeof block.data === "string"
              ? Uint8Array.from(atob(block.data), (c) => c.charCodeAt(0))
              : new Uint8Array(block.data);
          if (bytes.length !== count) throw Error("Incomplete download");
          const next = readEnd(size, offset, width, offset, bytes.length, block.sha256);
          if (next < 0) throw Error("Download checksum mismatch");
          hash.update(bytes);
          offset = next;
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
        if (peer || resumable) void call({ op: "cancel", id }).catch(() => undefined);
      };
      try {
        await runDownload(true);
        if (peer) clearHostPeerCooldown(ws, hostId);
      } catch (error) {
        if (!peer || signal.aborted || recoverRoute(error, false) !== REOPEN) throw error;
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
          error instanceof PeerFailure && error.code === "relay_unavailable"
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
