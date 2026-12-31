import { DIRECT, VIDEO_STALL_MS } from "yoke-wire/kernel/bindings";
import { kernel } from "yoke-wire/kernel/runtime";
import {
  surfaceLanReady,
  surfaceLanSelected,
  surfacePeerFrame,
  type SurfaceLanReply,
  type SurfaceViewport,
} from "yoke-wire/protocol/surface";
import { decodePeerPacket } from "yoke-wire/transport/peer-packet";
import { peerId } from "yoke-wire/transport/pooled-client";
import { LinkLost } from "yoke-wire/transport/route";
import type { SurfacePeer } from "./transport";
import type { SurfaceFrameMeta } from "./types";

type LanPeer = SurfacePeer & { start(): void };

function dial(
  url: string,
  offer: SurfaceLanReply,
  receive: (packet: unknown) => void,
  lost: () => void,
  signal: AbortSignal,
  compatible: (meta: SurfaceFrameMeta, epoch?: number) => boolean,
): Promise<LanPeer> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    const challenge = peerId();
    let ready = false;
    let started = false;
    let selected = false;
    let closed = false;
    let viewport: SurfaceViewport | undefined;
    let waiting: number | undefined;
    const dialMs = kernel().peerDialMs(DIRECT);
    let deadline = setTimeout(failed, dialMs);
    const startup = setTimeout(failed, dialMs + VIDEO_STALL_MS);
    let tick: ReturnType<typeof setTimeout>;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      clearTimeout(startup);
      clearTimeout(tick);
      signal.removeEventListener("abort", close);
      socket.close();
      reject(new LinkLost());
    };
    function failed() {
      if (closed) return;
      close();
      if (started) lost();
    }
    function next() {
      if (closed || socket.readyState !== WebSocket.OPEN) return;
      waiting = performance.now();
      socket.send(JSON.stringify({ type: "next", viewport }));
      deadline = setTimeout(failed, VIDEO_STALL_MS);
    }
    signal.addEventListener("abort", close, { once: true });
    socket.addEventListener("close", failed);
    socket.addEventListener("error", failed);
    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          type: "open",
          hostId: offer.hostId,
          surfaceId: offer.surfaceId,
          ticket: offer.ticket,
          challenge,
        }),
      );
    });
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      void read(event.data).catch(failed);
    });
    let listen: ((rttMs: number, fps: number) => void) | undefined;
    let previous = 0;
    let average = 0;
    let statsAt = 0;
    async function read(data: unknown) {
      if (closed) return;
      if (ready && typeof data === "string") {
        const reply = surfaceLanSelected.parse(JSON.parse(data));
        if (
          reply.hostId !== offer.hostId ||
          reply.surfaceId !== offer.surfaceId ||
          reply.session !== offer.session
        )
          throw new LinkLost();
        selected = true;
        return;
      }
      if (!ready && typeof data === "string") {
        const reply = surfaceLanReady.parse(JSON.parse(data));
        if (
          reply.challenge !== challenge ||
          reply.hostId !== offer.hostId ||
          reply.surfaceId !== offer.surfaceId
        )
          throw new LinkLost();
        clearTimeout(deadline);
        ready = true;
        next();
        return;
      }
      if (!ready || !(data instanceof ArrayBuffer) || waiting === undefined) throw new LinkLost();
      const now = performance.now();
      const rtt = now - waiting;
      waiting = undefined;
      const decoded = decodePeerPacket(new Uint8Array(data));
      if (!decoded?.payload) throw new LinkLost();
      const header = surfacePeerFrame.parse(decoded.header);
      if (
        header.hostId !== offer.hostId ||
        header.meta.surfaceId !== offer.surfaceId ||
        header.meta.tier !== "direct" ||
        header.meta.bytes !== decoded.payload.length
      )
        throw new LinkLost();
      const bytes = Uint8Array.from(decoded.payload).buffer;
      function present() {
        if (closed) return;
        clearTimeout(deadline);
        receive(JSON.stringify(header));
        receive(bytes);
        if (previous) average = average ? average * 0.8 + (now - previous) * 0.2 : now - previous;
        previous = now;
        if (average && now - statsAt >= 1000) {
          statsAt = now;
          listen?.(Math.round(rtt), Math.round(1000 / average));
        }
        tick = setTimeout(next, kernel().snapshotDelayMs(Math.min(12000, Math.round(rtt)), 1));
      }
      if (started) return present();
      if (!compatible(header.meta, header.geometryEpoch)) {
        clearTimeout(deadline);
        tick = setTimeout(next, kernel().snapshotDelayMs(Math.min(12000, Math.round(rtt)), 1));
        return;
      }
      const image = await createImageBitmap(new Blob([bytes], { type: header.meta.mime }));
      try {
        if (image.width !== header.meta.width || image.height !== header.meta.height)
          throw new LinkLost();
      } finally {
        image.close();
      }
      if (closed) return;
      if (!compatible(header.meta, header.geometryEpoch)) {
        clearTimeout(deadline);
        tick = setTimeout(next, kernel().snapshotDelayMs(Math.min(12000, Math.round(rtt)), 1));
        return;
      }
      clearTimeout(startup);
      resolve({
        route: "direct",
        lan: offer.session,
        start() {
          started = true;
          present();
        },
        setViewport(next) {
          viewport = next;
        },
        stats(report) {
          listen = report;
          return () => {
            if (listen === report) listen = undefined;
          };
        },
        sendInput(packet) {
          if (
            !selected ||
            !started ||
            closed ||
            socket.readyState !== WebSocket.OPEN ||
            socket.bufferedAmount
          )
            return false;
          socket.send(JSON.stringify(packet));
          return true;
        },
        close,
      });
    }
  });
}

export async function connectLanSurface(
  offer: SurfaceLanReply,
  receive: (packet: unknown) => void,
  lost: () => void,
  signal: AbortSignal,
  compatible: (meta: SurfaceFrameMeta, epoch?: number) => boolean,
) {
  const attempts = offer.endpoints.map(() => new AbortController());
  let selected = -1;
  try {
    const { path, index } = await Promise.any(
      offer.endpoints.map(async (url, index) => ({
        path: await dial(
          url,
          offer,
          receive,
          lost,
          AbortSignal.any([signal, attempts[index].signal]),
          compatible,
        ),
        index,
      })),
    );
    selected = index;
    return path;
  } finally {
    attempts.forEach((attempt, index) => {
      if (index !== selected) attempt.abort();
    });
  }
}
