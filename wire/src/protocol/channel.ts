import { z } from "zod";
import { unrefTimer } from "../timer";

const hello = z.object({
  epoch: z.uuid(),
  peer: z.uuid().optional(),
  received: z.int().nonnegative(),
});
const packet = z.union([
  z.object({ ack: z.int().nonnegative() }),
  z.object({
    seq: z.int().positive(),
    id: z.uuid().optional(),
    method: z.string().optional(),
    payload: z.unknown().optional(),
    error: z.string().optional(),
  }),
]);
type Handler = (method: string, payload: unknown) => unknown;

function connectionScoped(method: string) {
  return (
    method.startsWith("surface_") || method.startsWith("node_sync_") || method === "plugin_event"
  );
}

export class DeviceUnavailable extends Error {
  constructor(readonly status: 503 | 504) {
    super(
      status === 503
        ? "Device offline or disconnected. Result unknown. Reload before retrying."
        : "Device timed out. Result unknown. Reload before retrying.",
    );
    this.name = "DeviceUnavailable";
  }
}

type Frame = string | ArrayBuffer | Uint8Array | Uint8Array[];
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const maxFrameBytes = 96 * 1024 * 1024;

function frameText(frame: Frame) {
  if (typeof frame === "string") return frame;
  if (!Array.isArray(frame)) return decoder.decode(frame);
  const bytes = new Uint8Array(frame.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of frame) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(bytes);
}

function tooLarge(text: string) {
  if (text.length > maxFrameBytes) return true;
  if (text.length * 3 <= maxFrameBytes) return false;
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > maxFrameBytes) return true;
  }
  return false;
}

export interface ChannelSocket {
  send(data: string, callback?: (error?: Error) => void): void;
  terminate(): void;
  close?(code: number): void;
  ping?(): void;
  on(event: "close" | "error" | "pong", callback: () => void): void;
  on(event: "message", callback: (data: Frame) => void): void;
}

// Both directions have independent sequence numbers. Only replay frames when
// the receiver still holds the corresponding high-water mark.
export class Channel {
  private epoch = crypto.randomUUID();
  private peer?: string;
  private received = 0;
  private sent = 0;
  private outbox = new Map<number, string>();
  private waiting = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; cancel?: () => void }
  >();
  private socket?: ChannelSocket;
  connected = false;
  constructor(
    private handle: Handler,
    private change: (online: boolean, reset: boolean) => void,
  ) {}
  attach(ws: ChannelSocket, { clientKeepalive = false } = {}) {
    this.disconnect();
    this.socket = ws;
    let alive = true;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const beat =
      !clientKeepalive && ws.ping
        ? unrefTimer(
            setInterval(() => {
              if (!alive || !this.connected) return ws.terminate();
              alive = false;
              ws.ping?.();
            }, 15_000),
          )
        : undefined;
    // Android sends idle Channel probes at most two minutes apart when its network is available.
    // A server-side timeout still expires abandoned sockets without transmitting WebSocket pings.
    const trackTraffic = () => {
      if (!clientKeepalive || this.socket !== ws) return;
      clearTimeout(idle);
      idle = unrefTimer(
        setTimeout(
          () => {
            if (this.socket === ws) ws.terminate();
          },
          this.connected ? 180_000 : 15_000,
        ),
      );
    };
    trackTraffic();
    ws.on("pong", () => {
      alive = true;
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearInterval(beat);
      clearTimeout(idle);
      if (this.socket === ws) this.disconnect();
    });
    ws.send(JSON.stringify({ epoch: this.epoch, peer: this.peer, received: this.received }));
    ws.on("message", (raw) => {
      if (ws !== this.socket) return;
      try {
        const data: unknown = JSON.parse(frameText(raw));
        if (!this.connected) {
          const h = hello.parse(data);
          const reset = this.peer !== h.epoch || h.peer !== this.epoch;
          if (reset) {
            this.clear();
            this.peer = h.epoch;
          } else {
            this.ack(h.received);
            for (const msg of this.outbox.values()) ws.send(msg);
          }
          this.connected = true;
          clearTimeout(idle);
          idle = undefined;
          trackTraffic();
          this.change(true, reset);
          return;
        }
        const p = packet.parse(data);
        trackTraffic();
        if ("ack" in p) return this.ack(p.ack);
        if (p.seq > this.received + 1) throw Error("Sequence gap");
        if (p.seq > this.received) {
          this.received = p.seq;
          if (p.method) {
            const method = p.method;
            const scoped = connectionScoped(method);
            const peer = this.peer;
            const reply = (payload: unknown, error?: string) => {
              if (p.id && this.peer === peer && (!scoped || this.socket === ws)) {
                try {
                  this.enqueue({ id: p.id, payload, error }, { replay: !scoped });
                } catch {
                  this.enqueue(
                    { id: p.id, error: "Device response too large" },
                    { replay: !scoped },
                  );
                }
              }
            };
            void Promise.resolve()
              .then(() => {
                if (!scoped || (this.socket === ws && this.connected))
                  return this.handle(method, p.payload);
              })
              .then(
                (v) => reply(v),
                (e: unknown) => reply(null, e instanceof Error ? e.message : "Operation failed"),
              );
          } else if (p.id) {
            const pending = this.waiting.get(p.id);
            this.waiting.delete(p.id);
            if (p.error) pending?.reject(new Error(p.error));
            else pending?.resolve(p.payload);
          }
        }
        ws.send(JSON.stringify({ ack: this.received }));
      } catch {
        ws.terminate();
      }
    });
  }
  private ack(n: number) {
    if (n > this.sent) throw Error("Invalid acknowledgement");
    for (const k of this.outbox.keys()) {
      if (k > n) break;
      this.outbox.delete(k);
    }
  }
  private enqueue(data: object, { rejectOnFailure = false, replay = true } = {}) {
    if (!replay && rejectOnFailure && !this.connected) throw new DeviceUnavailable(503);
    const msg = JSON.stringify({ ...data, seq: this.sent + 1 });
    if (tooLarge(msg)) throw Error("Device message exceeds 96 MiB");
    const seq = ++this.sent;
    this.outbox.set(seq, msg);
    if (!replay) this.discard(seq);
    try {
      const ws = this.socket;
      if (this.connected && ws) {
        if (!replay && rejectOnFailure)
          ws.send(msg, (error) => {
            if (error && this.socket === ws) this.disconnect();
          });
        else ws.send(msg);
      }
    } catch {
      if (rejectOnFailure) this.discard(seq);
      this.disconnect();
      if (rejectOnFailure) throw new DeviceUnavailable(503);
    }
  }
  private discard(seq: number) {
    // A rejected write must not replay, but the next frame must stay contiguous.
    if (this.outbox.has(seq)) this.outbox.set(seq, JSON.stringify({ seq, payload: null }));
  }
  notify(method: string, payload: unknown, options?: { replay?: boolean }) {
    this.enqueue(
      { method, payload },
      connectionScoped(method) ? { replay: false, rejectOnFailure: true } : options,
    );
  }
  call<T>(method: string, payload: unknown, timeout?: number): Promise<T> {
    const id = crypto.randomUUID();
    const scoped = connectionScoped(method);
    return new Promise<T>((resolve, reject) => {
      this.enqueue({ method, payload, id }, { rejectOnFailure: true, replay: !scoped });
      if (scoped && !this.connected) throw new DeviceUnavailable(503);
      if (timeout === undefined && !scoped) {
        this.waiting.set(id, { resolve: (v) => resolve(v as T), reject });
        return;
      }
      const seq = this.sent;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = (status: 503 | 504 = 503) => {
        if (!this.waiting.delete(id)) return;
        this.discard(seq);
        if (timer !== undefined) clearTimeout(timer);
        reject(new DeviceUnavailable(status));
      };
      if (timeout !== undefined) timer = setTimeout(() => cancel(504), timeout);
      this.waiting.set(id, {
        cancel,
        resolve: (v) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          if (timer !== undefined) clearTimeout(timer);
          reject(e);
        },
      });
    });
  }
  disconnect(graceful = false) {
    const ws = this.socket;
    this.socket = undefined;
    for (const pending of this.waiting.values()) pending.cancel?.();
    if (this.connected) {
      this.connected = false;
      this.change(false, false);
    }
    try {
      if (graceful && ws?.close) ws.close(1000);
      else ws?.terminate();
    } catch {
      // The transport may already have closed before its close event is delivered.
    }
  }
  private clear() {
    for (const p of this.waiting.values())
      p.reject(Error("Peer restarted. Verify the previous result before retrying."));
    this.waiting.clear();
    this.outbox.clear();
    this.sent = this.received = 0;
  }
  close(graceful = false) {
    this.disconnect(graceful);
    this.peer = undefined;
    this.clear();
  }
}
