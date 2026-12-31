import { peerId } from "yoke-wire/transport/pooled-client";
import type { SurfaceCenter } from "./transport";
import { surfaceLanReply } from "yoke-wire/protocol/surface";

type WireSocket = Pick<WebSocket, "readyState" | "send" | "close">;
type Receive = Parameters<SurfaceCenter["subscribe"]>[0];
type Connection = Parameters<SurfaceCenter["subscribe"]>[1];
type Query = Parameters<SurfaceCenter["request"]>[0];
type Pending = { query: Query; reply: Receive; timer: ReturnType<typeof setTimeout> };

export function createSurfaceCenter() {
  let socket: WireSocket | undefined;
  const listeners = new Set<{ receive: Receive; changed: Connection }>();
  const pending = new Map<string, Pending>();

  function forget(id: string) {
    clearTimeout(pending.get(id)?.timer);
    return pending.delete(id);
  }

  function change(next?: WireSocket) {
    if (socket === next) return;
    socket = next;
    for (const id of pending.keys()) forget(id);
    for (const { changed } of [...listeners]) {
      if (socket !== next) break;
      changed(!!next);
    }
  }

  const center: SurfaceCenter = {
    connected: () => socket?.readyState === WebSocket.OPEN,
    disconnect() {
      const active = socket;
      change();
      active?.close();
    },
    send(request) {
      if (!center.connected()) return false;
      try {
        socket!.send(JSON.stringify(request));
        return true;
      } catch {
        center.disconnect();
        return false;
      }
    },
    request(query, reply) {
      const id = query.requestId ?? peerId();
      if (pending.size >= 128 || pending.has(id)) return false;
      pending.set(id, { query, reply, timer: setTimeout(() => forget(id), 12000) });
      if (center.send({ ...query, requestId: id })) return true;
      forget(id);
      return false;
    },
    subscribe(receive, changed) {
      const listener = { receive, changed };
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    ...center,
    up: (active: WireSocket) => change(active),
    down(active: WireSocket) {
      if (socket === active) change();
    },
    receive(active: WireSocket, message: Record<string, unknown>) {
      const { type, requestId } = message;
      if (typeof type !== "string" || !type.startsWith("surface_")) return false;
      if (socket !== active) return true;
      if (typeof requestId === "string") {
        const match = pending.get(requestId);
        if (match?.query.type === "surface_lan") {
          const parsed = surfaceLanReply.safeParse(message);
          if (
            (type === "surface_error" && message.operation === match.query.type) ||
            (parsed.success &&
              parsed.data.hostId === match.query.hostId &&
              parsed.data.surfaceId === match.query.surfaceId)
          ) {
            forget(requestId);
            match.reply(message);
          }
          return true;
        }
        if (
          match?.query.type === "surface_snapshot" &&
          type === "surface_error" &&
          message.operation === "surface_snapshot"
        ) {
          forget(requestId);
          match.reply(message);
          return true;
        }
        if (
          match &&
          ((match.query.type === "surface_list" &&
            type === "surface_list" &&
            Array.isArray(message.surfaces)) ||
            (match.query.type === "surface_snapshot" &&
              type === "surface_frame" &&
              message.hostId === match.query.hostId &&
              typeof message.meta === "object" &&
              message.meta !== null &&
              "surfaceId" in message.meta &&
              message.meta.surfaceId === match.query.surfaceId &&
              "tier" in message.meta &&
              message.meta.tier === "server" &&
              typeof message.data === "string"))
        ) {
          forget(requestId);
          match.reply(message);
        }
        if (type !== "surface_error") return true;
        forget(requestId);
      }
      for (const { receive } of [...listeners]) receive(message);
      return true;
    },
  };
}
