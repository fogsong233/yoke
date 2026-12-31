import { LinkLost, PeerFailure } from "yoke-wire/transport/route";
import type { SurfaceWatchFailureCode } from "yoke-wire/protocol/surface";
import { SurfaceRouter, SurfaceWatchFailure, type SurfaceClientAccess } from "./router";

type Send = (message: unknown) => void | Promise<void>;
type Session = ReturnType<SurfaceRouter["connectClient"]> & { send: Send };

export class SurfaceSessions<Socket> {
  readonly router = new SurfaceRouter();
  private readonly sessions = new Map<Socket, Session>();

  connect(
    socket: Socket,
    access: Omit<SurfaceClientAccess, "state" | "list" | "media" | "grantFailed" | "receipt">,
    write: Send,
    close: () => void,
  ) {
    const failed = () => {
      this.disconnect(socket);
      try {
        close();
      } catch {
        return;
      }
    };
    const send: Send = (message) => {
      if (!this.sessions.has(socket)) return;
      try {
        return write(message)?.catch(failed);
      } catch {
        failed();
      }
    };
    this.sessions.set(socket, {
      ...this.router.connectClient({
        ...access,
        state: send,
        list: send,
        receipt: send,
        media: send,
        grantFailed: (target) =>
          send({
            type: "surface_error",
            operation: "surface_lease_grant",
            code: "denied",
            ...target,
          }),
      }),
      send,
    });
  }

  disconnect(socket: Socket) {
    const session = this.sessions.get(socket);
    this.sessions.delete(socket);
    session?.disconnect();
  }

  route(socket: Socket, raw: unknown) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      !raw.type.startsWith("surface_")
    )
      return false;
    const session = this.sessions.get(socket);
    if (!session) return true;
    const requestId =
      "requestId" in raw && typeof raw.requestId === "string" && raw.requestId.length <= 256
        ? raw.requestId
        : undefined;
    const failed = (error: unknown) => {
      const code: SurfaceWatchFailureCode =
        error instanceof SurfaceWatchFailure
          ? error.code
          : error instanceof LinkLost
            ? "media"
            : error instanceof PeerFailure && error.code === "denied"
              ? "denied"
              : "unavailable";
      void session.send({
        type: "surface_error",
        operation: raw.type,
        code,
        hostId: "hostId" in raw ? raw.hostId : undefined,
        surfaceId: "surfaceId" in raw ? raw.surfaceId : undefined,
        requestId,
        message:
          error instanceof Error && error.name !== "ZodError"
            ? error.message
            : "Invalid surface request",
      });
    };
    try {
      const reply = session.handle(raw);
      if (reply instanceof Promise) {
        void reply.then((body) => session.send(body), failed);
      } else if (reply && "type" in reply) void session.send(reply);
    } catch (error) {
      failed(error);
    }
    return true;
  }

  close() {
    for (const socket of this.sessions.keys()) this.disconnect(socket);
    this.router.close();
  }
}
