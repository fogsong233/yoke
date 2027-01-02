import { t as uiText } from "../i18n/runtime";
import {
  desktopReceiver,
  observeVideo,
  prepareDesktopOffer,
  probeVideoFrame,
  videoStats,
} from "./desktop-video";
import type { FileTarget } from "yoke-wire/protocol/shares";
import { fileQuery } from "../core/file-target";
import { validAck, windowEnd } from "yoke-wire/transfer/core";
import { MultiplexPeer } from "yoke-wire/transport/multiplex";
import { encodePeerPacket, receivePeerPacket } from "yoke-wire/transport/peer-packet";
import { blockSize, transferWindow, type Block, type RtcFactory } from "yoke-wire/transport/peer";
import { PeerPool, untilAborted, type PooledPath } from "yoke-wire/transport/pool";
import { channelClient, peerId } from "yoke-wire/transport/pooled-client";
import {
  dedicatedSurfacePeer,
  peerClientHeader,
  parsePeerReply,
  surfacePeerHeader,
} from "yoke-wire/transport/peer-reply";
import type { PeerRequest } from "yoke-wire/transport/pool-signal";
import {
  GatewayUnavailable,
  LinkLost,
  PeerFailure,
  type Route,
  type StatusCallback,
} from "yoke-wire/transport/route";
import type { ConnectSurfacePeer, SurfacePeer } from "../surface/transport";
import type { SurfacePeerRef, SurfaceTarget } from "../surface/types";
import { responseFailure } from "./peer-http";

type BrowserPath = Pick<MultiplexPeer, "route" | "available" | "open" | "close"> & {
  id: string;
  connection: RTCPeerConnection;
  video?: RTCPeerConnection;
  videoOffer?: Promise<string>;
  media?: MediaStream;
  onMedia?: (listener: (stream: MediaStream | null) => void) => () => void;
};
type KnownWorkspace = { id: string; hostId: string; archivedAt?: number | null };
type PeerTarget = FileTarget | { surfaceHost: string };
type MediaOffer = { media: "av" | "video"; surfaceId: string; desktop: boolean };
let workspaces = new Map<string, string>();
let devices = new Set<string>();
let mediaDevices = new Set<string>();
let centerOnline = false;
let page: string | undefined;
const pool = new PeerPool<string, BrowserPath>();
const unsupported = new Set<string>();
const focused = new Map<string, { ws: FileTarget; warm: () => void }>();

class PeerUnsupported extends Error {}
class SignalingOffline extends Error {}
class StaleConnection extends LinkLost {}

export function peerClientHeaders() {
  return { [peerClientHeader]: (page ??= peerId()) };
}

export function syncPeerWorkspaces(
  list: KnownWorkspace[],
  hosts: { id: string; connected: boolean; peerMedia?: true }[],
  online: boolean,
) {
  workspaces = new Map(list.filter((w) => !w.archivedAt).map((w) => [w.id, w.hostId]));
  const present = new Set(hosts.filter((host) => host.connected).map((host) => host.id));
  for (const host of devices) if (!present.has(host)) unsupported.delete(host);
  devices = present;
  mediaDevices = new Set(
    hosts.filter((host) => host.connected && host.peerMedia === true).map((host) => host.id),
  );
  centerOnline = online;
}

export function hasReadyPeer(ws: FileTarget, hostId?: string) {
  const host = typeof ws === "string" ? workspaces.get(ws) : ws.device;
  if (
    !centerOnline ||
    !host ||
    (hostId && hostId !== host) ||
    !devices.has(host) ||
    !navigator.onLine
  )
    return false;
  const state = pool.readyPath(host)?.connection.iceConnectionState;
  return state === "connected" || state === "completed";
}

export function closePeerConnections() {
  pool.close();
  unsupported.clear();
}

function waitForNetwork(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      finish();
      reject(new LinkLost());
    };
    const ready = () => {
      finish();
      resolve();
    };
    const finish = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", ready);
      signal.removeEventListener("abort", abort);
    };
    const timer = window.setTimeout(ready, delay);
    window.addEventListener("online", ready, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function post(ws: PeerTarget, request: PeerRequest, signal?: AbortSignal, keepalive = false) {
  const limit = AbortSignal.timeout(17000);
  if (!keepalive && !navigator.onLine) throw new SignalingOffline(uiText("browserOffline"));
  const query =
    typeof ws !== "string" && "surfaceHost" in ws
      ? new URLSearchParams(ws).toString()
      : fileQuery(ws);
  const response = await fetch("api/peer?" + query, {
    method: "POST",
    mode: "same-origin",
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      ...peerClientHeaders(),
      ...(request.op === "offer" && request.media && { [surfacePeerHeader]: dedicatedSurfacePeer }),
    },
    body: JSON.stringify(request),
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
    keepalive,
  }).catch((error: unknown) => {
    if (error instanceof TypeError && !keepalive)
      throw new SignalingOffline(uiText("peerSignalingUnavailable"));
    throw error;
  });
  if (response.type === "opaqueredirect") throw new PeerFailure("denied", uiText("signInAgain"));
  if (!response.ok) {
    const failure = await responseFailure(response);
    if (failure instanceof GatewayUnavailable) throw new LinkLost(failure.message);
    if (failure instanceof PeerFailure) {
      switch (failure.code) {
        case "link_lost":
          throw new StaleConnection();
        case "channel_lost":
          throw new LinkLost();
        case "offline":
          throw new SignalingOffline(failure.message);
      }
    }
    throw failure;
  }
  const payload: unknown = await response.json().catch(() => null);
  const reply = parsePeerReply(payload, request.op === "offer" && Boolean(request.media));
  if (reply.op === "unsupported" && request.op === "offer") throw new PeerUnsupported();
  if (reply.op === "lost") throw new StaleConnection();
  return reply;
}

function attachMediaTracker(connection: RTCPeerConnection) {
  if (typeof MediaStream === "undefined") return;
  const mediaStream = new MediaStream();
  const listeners = new Set<(stream: MediaStream | null) => void>();
  const trackCleanups = new Map<MediaStreamTrack, () => void>();
  const muted = new Map<MediaStreamTrack, boolean>();
  let closed = false;

  const current = () => {
    const tracks = mediaStream.getTracks();
    return tracks.some((t) => t.readyState !== "ended") ? mediaStream : null;
  };
  const emit = () => {
    if (closed) return;
    for (const track of [...mediaStream.getTracks()]) {
      if (track.readyState === "ended") {
        mediaStream.removeTrack(track);
        trackCleanups.get(track)?.();
        trackCleanups.delete(track);
      }
    }
    const tracks = mediaStream.getTracks();
    if (tracks.length === muted.size && tracks.every((track) => muted.get(track) === track.muted))
      return;
    muted.clear();
    for (const track of tracks) muted.set(track, track.muted);
    const active = current();
    for (const listener of listeners) listener(active);
  };
  const addTrack = (track: MediaStreamTrack) => {
    if (closed || trackCleanups.has(track) || track.readyState === "ended") return;
    mediaStream.addTrack(track);
    const changed = () => emit();
    track.addEventListener("unmute", changed);
    track.addEventListener("mute", changed);
    track.addEventListener("ended", changed);
    trackCleanups.set(track, () => {
      track.removeEventListener("unmute", changed);
      track.removeEventListener("mute", changed);
      track.removeEventListener("ended", changed);
    });
    emit();
  };
  connection.ontrack = (event) => {
    if (event.receiver) {
      const receiver = event.receiver as RTCRtpReceiver & {
        jitterBufferTarget?: number | null;
        playoutDelayHint?: number;
      };
      if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
      if ("playoutDelayHint" in receiver) receiver.playoutDelayHint = 0;
    }
    if (event.track) addTrack(event.track);
    for (const stream of event.streams ?? []) {
      for (const track of stream.getTracks()) addTrack(track);
    }
  };
  return {
    get media() {
      return current() ?? undefined;
    },
    onMedia(listener: (stream: MediaStream | null) => void) {
      listeners.add(listener);
      const active = current();
      if (active) listener(active);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      if (closed) return;
      closed = true;
      connection.ontrack = null;
      for (const [track, cleanup] of trackCleanups) {
        cleanup();
        mediaStream.removeTrack(track);
      }
      trackCleanups.clear();
      muted.clear();
      for (const listener of listeners) listener(null);
      listeners.clear();
    },
  };
}

function dial(ws: PeerTarget, host: string, mediaOffer?: MediaOffer) {
  const isSurface = typeof ws !== "string" && "surfaceHost" in ws;
  async function connect(
    route: Route,
    signal: AbortSignal,
    checking: () => void,
  ): Promise<BrowserPath> {
    if (!isSurface && unsupported.has(host)) throw new PeerUnsupported();
    const id = peerId();
    let peer: MultiplexPeer | undefined;
    let mediaTracker: ReturnType<typeof attachMediaTracker>;
    let video: RTCPeerConnection | undefined;
    let connected = false;
    let closing = false;
    const stop = () => {
      const active = focused.get(host)?.ws;
      const workspace = isSurface
        ? ws
        : (active ??
          (typeof ws !== "string" || workspaces.get(ws) === host
            ? ws
            : ([...workspaces].find(([, device]) => device === host)?.[0] ?? ws)));
      void post(workspace, { op: "close", link: id }, undefined, true).catch(() => undefined);
    };
    try {
      const offer: PeerRequest = mediaOffer
        ? { op: "offer", link: id, route, media: mediaOffer.media, surfaceId: mediaOffer.surfaceId }
        : { op: "offer", link: id, route };
      const reply = await post(ws, offer, signal);
      if (reply.op !== "description") throw Error(uiText("invalidPeerOffer"));
      let connection!: RTCPeerConnection;
      const browser: RtcFactory = (config) => {
        const rtcConfig = {
          ...config,
          bundlePolicy: "max-bundle" as const,
          rtcpMuxPolicy: "require" as const,
        };
        connection = new RTCPeerConnection(rtcConfig);
        if (mediaOffer?.media === "video" && mediaOffer.desktop)
          video = new RTCPeerConnection(rtcConfig);
        if (mediaOffer) mediaTracker = attachMediaTracker(video ?? connection);
        return connection as unknown as ReturnType<RtcFactory>;
      };
      peer = new MultiplexPeer(browser, route, reply.servers, () => {
        video?.close();
        mediaTracker?.close();
        stop();
        if (!mediaOffer && connected && !closing && route === "direct") {
          setTimeout(() => focused.get(host)?.warm(), 500);
        }
      });
      let videoOffer: Promise<string> | undefined;
      if (video) {
        videoOffer = prepareDesktopOffer(video);
        void videoOffer.catch(() => {});
      }
      const abort = () => peer?.close();
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        const sdp = await peer.describe(reply.sdp);
        checking();
        if ((await post(ws, { op: "accept", link: id, sdp }, signal)).op !== "ok")
          throw Error(uiText("invalidPeerAnswer"));
        await peer.ready();
      } finally {
        signal.removeEventListener("abort", abort);
      }
      connected = true;
      const link = peer;
      const tracker = mediaTracker;
      return {
        id,
        connection,
        video,
        videoOffer,
        route,
        get media() {
          return tracker?.media;
        },
        onMedia: tracker ? (listener) => tracker.onMedia(listener) : undefined,
        get available() {
          return link.available;
        },
        open: (...args) => link.open(...args),
        close() {
          closing = true;
          video?.close();
          tracker?.close();
          link.close();
        },
      };
    } catch (error) {
      video?.close();
      mediaTracker?.close();
      if (peer) peer.close();
      else if (!(error instanceof PeerUnsupported)) stop();
      if (!isSurface && error instanceof PeerUnsupported) unsupported.add(host);
      throw error;
    }
  }
  return async (route: Route, signal: AbortSignal, checking: () => void) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await connect(route, signal, checking);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SignalingOffline) || attempt >= 2) throw error;
        await waitForNetwork(signal, navigator.onLine ? 1000 : 6000);
      }
    }
  };
}

function inputSender(path: BrowserPath, channel: ReturnType<BrowserPath["open"]>) {
  return (packet: object) => {
    if (!path.available || !channel.available) return false;
    const encoded = encodePeerPacket(packet);
    return !!encoded && channel.notify(encoded);
  };
}

export function connectPooledSurface<Path extends PooledPath>(
  acquire: (hostId: string) => ReturnType<PeerPool<string, Path>["acquire"]>,
  attach: (
    path: Path,
    target: SurfaceTarget,
    receive: (packet: unknown) => void,
    disconnected: () => void,
    signal: AbortSignal,
  ) => Promise<
    (() => void) | { close(): void; ref: SurfacePeerRef; sendInput?: SurfacePeer["sendInput"] }
  >,
): ConnectSurfacePeer {
  return async (target, receive, disconnected, signal) => {
    const lease = acquire(target.hostId);
    let detach: (() => void) | undefined;
    const release = () => lease.close();
    const close = () => {
      signal.removeEventListener("abort", release);
      detach?.();
      release();
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      const path = await lease.ready(undefined, signal);
      const stream = await attach(path, target, receive, disconnected, signal);
      detach = typeof stream === "function" ? stream : () => stream.close();
      signal.throwIfAborted();
      return {
        route: path.route,
        close,
        ...(typeof stream === "function" ? {} : { ref: stream.ref, sendInput: stream.sendInput }),
      };
    } catch (error) {
      close();
      throw error;
    }
  };
}

const pooledSurface = connectPooledSurface<BrowserPath>(
  (host) => pool.acquire(host, dial({ surfaceHost: host }, host)),
  async (path, _target, receive, disconnected, signal) => {
    const label = peerId();
    let closed = false;
    const channel = path.open(
      label,
      () => {
        if (!closed) disconnected();
      },
      path.video
        ? desktopReceiver(path.video, receivePeerPacket(receive), path.videoOffer)
        : receivePeerPacket(receive),
      undefined,
      "high",
    );
    const close = () => {
      closed = true;
      channel.close();
    };
    try {
      await untilAborted(channel.ready(), signal);
      return {
        close,
        ref: { page: peerClientHeaders()[peerClientHeader], link: path.id, channel: label },
        sendInput: inputSender(path, channel),
      };
    } catch (error) {
      close();
      throw error;
    }
  },
);

async function connectSurfaceMedia(
  target: Parameters<ConnectSurfacePeer>[0],
  receive: Parameters<ConnectSurfacePeer>[1],
  disconnected: Parameters<ConnectSurfacePeer>[2],
  signal: AbortSignal,
  mediaOffer: MediaOffer,
  options: Parameters<ConnectSurfacePeer>[4],
) {
  const mediaPool = new PeerPool<string, BrowserPath>();
  const openPath = dial({ surfaceHost: target.hostId }, target.hostId, mediaOffer);
  const route = options?.route;
  const lease = route ? undefined : mediaPool.acquire(target.hostId, openPath);
  let dedicated: BrowserPath | undefined;
  let closed = false;
  let offMedia: (() => void) | undefined;
  let channel: ReturnType<BrowserPath["open"]> | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    channel?.close();
    lease?.close();
    dedicated?.close();
    mediaPool.close();
    offMedia?.();
    offMedia = undefined;
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const path = route
      ? (dedicated = await openPath(route, signal, () => {}))
      : await lease!.ready(undefined, signal);
    if (closed) dedicated?.close();
    signal.throwIfAborted();
    const label = peerId();
    channel = path.open(
      label,
      () => {
        if (!closed) disconnected();
      },
      path.video
        ? desktopReceiver(path.video, receivePeerPacket(receive), path.videoOffer)
        : receivePeerPacket(receive),
      undefined,
      "high",
    );
    await untilAborted(channel.ready(), signal);
    signal.throwIfAborted();
    return {
      route: path.route,
      observeVideo: observeVideo(path.video ?? path.connection),
      probeVideo: probeVideoFrame,
      stats: (report: (rttMs: number, fps: number) => void) =>
        videoStats(path.video ?? path.connection, report),
      ref: { page: peerClientHeaders()[peerClientHeader], link: path.id, channel: label },
      get media() {
        return path.media;
      },
      onMedia(listener: (stream: MediaStream | null) => void) {
        offMedia?.();
        const detach = path.onMedia?.(listener);
        offMedia = detach;
        return () => {
          detach?.();
          if (offMedia === detach) offMedia = undefined;
        };
      },
      sendInput: inputSender(path, channel),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

export const connectSurfacePeer: ConnectSurfacePeer = (target, receive, lost, signal, options) => {
  if (typeof RTCPeerConnection === "undefined") return Promise.reject(new PeerUnsupported());
  const wantsMedia =
    Boolean(options?.stream) || (options?.kind === "android" && mediaDevices.has(target.hostId));
  if (wantsMedia)
    return connectSurfaceMedia(
      target,
      receive,
      lost,
      signal,
      {
        media: options?.stream ?? "av",
        surfaceId: target.surfaceId,
        desktop: options?.kind === "desktop",
      },
      options,
    ).catch((error: unknown) => {
      signal.throwIfAborted();
      if (!(error instanceof LinkLost || error instanceof PeerUnsupported)) throw error;
      if (options?.kind === "desktop" || options?.route) throw error;
      return pooledSurface(target, receive, lost, signal);
    });
  return pooledSurface(target, receive, lost, signal);
};

export function focusPeer(ws: FileTarget, host: string) {
  if (typeof RTCPeerConnection === "undefined") return;
  let leave: (() => void) | undefined;
  const warm = () => {
    leave?.();
    leave = undefined;
    if (
      centerOnline &&
      devices.has(host) &&
      navigator.onLine &&
      document.visibilityState !== "hidden"
    )
      leave = pool.warm(host, dial(ws, host));
  };
  focused.set(host, { ws, warm });
  warm();
  window.addEventListener("online", warm);
  window.addEventListener("pageshow", warm);
  document.addEventListener("visibilitychange", warm);
  return () => {
    leave?.();
    if (focused.get(host)?.warm === warm) focused.delete(host);
    window.removeEventListener("online", warm);
    window.removeEventListener("pageshow", warm);
    document.removeEventListener("visibilitychange", warm);
  };
}

export function pooledTransfer(
  ws: FileTarget,
  hostId: string | undefined,
  id: string,
  signal: AbortSignal,
  changed: StatusCallback,
  legacy: () => ReturnType<typeof import("./peer-transfer").legacyPeerTransfer>,
) {
  const host =
    typeof ws === "string" ? (workspaces.get(ws) ?? hostId ?? "workspace:" + ws) : ws.device;
  const lease = pool.acquire(host, dial(ws, host));
  let previous: ReturnType<typeof legacy> | undefined;
  const terminal = new AbortController();
  const client = channelClient(
    lease,
    async (link, channel, active, end) => {
      const q = { op: "bind", link: link.id, channel, transfer: id } as const;
      try {
        if ((await post(ws, q, active)).op !== "ok") throw Error(uiText("invalidChannelBinding"));
      } catch (error) {
        if (error instanceof StaleConnection) link.close();
        if (!(error instanceof SignalingOffline)) throw error;
        await waitForNetwork(active, navigator.onLine ? 1000 : 6000);
        throw new LinkLost();
      }
      active.throwIfAborted();
      let timer: number;
      const keep = () => {
        if (!active.aborted)
          timer = window.setTimeout(() => {
            void post(ws, { op: "keep", link: link.id, channel }, active).then(
              keep,
              (error: unknown) => {
                if (active.aborted) return;
                if (error instanceof SignalingOffline) keep();
                else if (error instanceof StaleConnection) link.close();
                else if (error instanceof LinkLost) end();
                else terminal.abort(error);
              },
            );
          }, 6500);
      };
      keep();
      active.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    },
    AbortSignal.any([signal, terminal.signal]),
    changed,
  );

  async function exchange<T>(
    pooled: () => Promise<T>,
    single: (value: ReturnType<typeof legacy>) => Promise<T>,
  ) {
    if (previous) return single(previous);
    try {
      return await pooled();
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PeerUnsupported)) throw error;
      client.close();
      previous = legacy();
      return single(previous);
    }
  }
  function split(offset: number, bytes: number, data?: Uint8Array) {
    if (bytes < 0 || bytes > blockSize * transferWindow)
      throw Error(uiText("invalidTransferWindow"));
    const blocks: Block[] = [];
    for (let index = 0; index < bytes; index += blockSize)
      blocks.push({
        offset: offset + index,
        data: data?.subarray(index, index + blockSize) ?? new Uint8Array(0),
      });
    return blocks;
  }
  return {
    close() {
      previous?.close();
      client.close();
    },
    path: () => pool.readyPath(host),
    legacy: () => previous,
    async write(offset: number, data: Uint8Array) {
      const blocks = split(offset, data.length, data);
      await exchange(
        async () => {
          const receipts = await client.exchangeWindow(blocks);
          if (
            receipts.length !== blocks.length ||
            receipts.some((reply, i) => !validAck(blocks[i].offset, reply))
          )
            throw Error(uiText("invalidUploadReceipt"));
        },
        async (single) => {
          for (const block of blocks)
            if (
              (await single.write(block.offset, block.data)).offset !==
              block.offset + block.data.length
            )
              throw Error(uiText("invalidUploadReceipt"));
        },
      );
      return { offset: offset + data.length };
    },
    async read(offset: number, bytes: number) {
      const blocks = split(offset, bytes);
      const replies = await exchange(
        () => client.exchangeWindow(blocks),
        async (single) => {
          const replies: Block[] = [];
          for (const block of blocks) {
            const result = await single.read(
              block.offset,
              windowEnd(offset + bytes, block.offset) - block.offset,
            );
            replies.push({ offset: result.offset, data: result.data, tag: result.sha256 });
          }
          return replies;
        },
      );
      const data = new Uint8Array(bytes);
      let received = 0;
      for (const reply of replies) {
        if (
          reply.offset !== offset + received ||
          reply.data.length !== windowEnd(bytes, received) - received
        )
          throw Error(uiText("incompleteDownload"));
        data.set(reply.data, received);
        received += reply.data.length;
        if (received !== bytes && reply.tag) throw Error(uiText("unexpectedDownloadChecksum"));
      }
      if (received !== bytes) throw Error(uiText("incompleteDownload"));
      return { offset, data, sha256: replies.at(-1)?.tag };
    },
  };
}
