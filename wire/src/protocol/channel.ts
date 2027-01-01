import { z } from "zod";
import * as K from "../kernel/bindings";
import { DeviceChannel, NodeLink } from "../kernel/machines";
import { kernel } from "../kernel/runtime";
import { unrefTimer } from "../timer";
import { PeerFailure, TransferFailure, readFailure } from "./failure";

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
    code: z.string().optional(),
  }),
]);
type Message = Exclude<z.infer<typeof packet>, { ack: number }>;
const recovery = new Set<string>(K.CH_RECOVERY.split("/"));

function packetKind(p: Message) {
  const method = p.method;
  if (!method) return p.id ? K.CH_DURABLE : K.CH_EPHEMERAL;
  if (connectionScoped(method)) return K.CH_EPHEMERAL;
  const action = (p.payload as { action?: unknown } | null)?.action;
  const key = method === "action" && typeof action === "string" ? method + "." + action : method;
  return recovery.has(key) ? K.CH_RESTORE : K.CH_DURABLE;
}

type Handler = (method: string, payload: unknown) => unknown;

function connectionScoped(method: string) {
  return (
    method.startsWith("surface_") ||
    method.startsWith("node_sync_") ||
    method === "plugin_event" ||
    method === "usage_library" ||
    method === "library_devices" ||
    method === "library_ice" ||
    method === "library_execute" ||
    method === "library_session" ||
    method === "library_permission" ||
    method === "library_permission_ended" ||
    method === "library_surface_bind" ||
    method === "library_surface_call" ||
    method === "fingerprint_progress" ||
    method === "fingerprint_rpc"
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
const clock = () => Math.floor(performance.now());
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
  private readonly flow = new DeviceChannel();
  private readonly link = new NodeLink();
  private readonly deferred: Message[] = [];
  private outbox = new Map<number, string>();
  private waiting = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; cancel?: () => void }
  >();
  private socket?: ChannelSocket;
  get connected() {
    return this.flow.negotiated === 1;
  }
  constructor(
    private handle: Handler,
    private change: (online: boolean, reset: boolean) => void,
    private registration?: { publish: () => void; ready?: () => void },
  ) {}

  recordFailure(jitter: number) {
    const now = clock();
    this.link.step(K.LINK_FAIL, now, jitter);
    return this.link.due - now;
  }

  // Both center adapters pass the untrusted header without coercion.
  attachDevice(ws: ChannelSocket, keepalive: unknown) {
    this.attach(ws, { clientKeepalive: keepalive === K.NODE_KEEPALIVE });
  }
  attach(
    ws: ChannelSocket,
    {
      clientKeepalive = false,
      nodeProfile,
    }: { clientKeepalive?: boolean; nodeProfile?: number } = {},
  ) {
    this.disconnect();
    this.socket = ws;
    let alive = true;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const managed = clientKeepalive || nodeProfile !== undefined;
    const { flow, link } = this;
    flow.step(K.CH_OPEN, 0, Number(!!this.registration), 1);
    const beat =
      !managed && ws.ping
        ? unrefTimer(
            setInterval(() => {
              if (!alive || !this.connected) return ws.terminate();
              alive = false;
              ws.ping?.();
            }, kernel().centerHandshakeMs()),
          )
        : undefined;
    const schedule = () => {
      if (!managed || this.socket !== ws) return;
      clearTimeout(idle);
      idle = unrefTimer(
        setTimeout(
          () => {
            if (this.socket !== ws) return;
            const action = link.step(K.LINK_TICK, clock(), flow.sent);
            if (action === K.LINK_EXPIRED) return ws.terminate();
            if (action === K.LINK_PROBE) this.enqueue({ payload: null }, { replay: false });
            schedule();
          },
          Math.max(0, link.due - clock()),
        ),
      );
    };
    const traffic = () => {
      if (!managed) return;
      link.step(K.LINK_TRAFFIC, clock(), flow.registered, flow.acknowledged);
      schedule();
    };
    if (managed) {
      link.step(K.LINK_START, clock(), nodeProfile ?? K.LINK_CENTER);
      schedule();
    }
    ws.on("pong", () => {
      alive = true;
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearInterval(beat);
      clearTimeout(idle);
      if (this.socket === ws) this.disconnect();
    });
    ws.send(JSON.stringify({ epoch: this.epoch, peer: this.peer, received: flow.received }));
    ws.on("message", (raw) => {
      if (ws !== this.socket) return;
      try {
        const data: unknown = JSON.parse(frameText(raw));
        if (!this.connected) {
          const h = hello.parse(data);
          const result = flow.step(
            K.CH_HELLO,
            Number(this.peer === h.epoch),
            Number(h.peer === this.epoch),
            h.received,
          );
          if (result < 0) throw Error("Invalid replay cursor");
          if (result === K.CH_RESET) {
            this.clear();
            this.peer = h.epoch;
          } else {
            this.prune();
            for (const msg of this.outbox.values()) ws.send(msg);
          }
          this.change(true, result === K.CH_RESET);
        } else {
          const p = packet.parse(data);
          if ("ack" in p) {
            const result = flow.step(K.CH_ACK, p.ack);
            if (result < 0) throw Error("Invalid acknowledgement");
            this.prune();
            if (result === K.CH_REGISTERED) {
              this.registration?.ready?.();
              for (const pending of this.deferred.splice(0)) this.deliver(ws, pending);
            }
          } else {
            const result = flow.step(
              K.CH_PACKET,
              p.seq,
              Number(!!p.method),
              Number(!!p.id),
              packetKind(p),
            );
            if (result < 0) throw Error("Invalid channel sequence");
            if (result === K.CH_DEFER) this.deferred.push(p);
            if (result === K.CH_DISPATCH || result === K.CH_RESOLVE) this.deliver(ws, p);
            ws.send(JSON.stringify({ ack: flow.received }));
          }
        }
        if (flow.needSettings) this.registration?.publish();
        traffic();
      } catch {
        ws.terminate();
      }
    });
  }
  private deliver(ws: ChannelSocket, p: Message) {
    if (p.method) {
      const method = p.method;
      const scoped = connectionScoped(method);
      const peer = this.peer;
      const reply = (payload: unknown, failure?: Error) => {
        if (p.id && this.peer === peer && (!scoped || this.socket === ws)) {
          try {
            const code =
              failure instanceof PeerFailure || failure instanceof TransferFailure
                ? failure.code
                : undefined;
            this.enqueue({ id: p.id, payload, error: failure?.message, code }, { replay: !scoped });
          } catch {
            this.enqueue({ id: p.id, error: "Device response too large" }, { replay: !scoped });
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
          (e: unknown) => reply(null, e instanceof Error ? e : Error("Operation failed")),
        );
    } else if (p.id) {
      const pending = this.waiting.get(p.id);
      this.waiting.delete(p.id);
      if (p.error !== undefined) pending?.reject(readFailure(p.code, p.error));
      else pending?.resolve(p.payload);
    }
  }
  private prune() {
    for (const k of this.outbox.keys()) {
      if (k > this.flow.acknowledged) break;
      this.outbox.delete(k);
    }
  }
  private enqueue(data: object, { rejectOnFailure = false, replay = true, settings = false } = {}) {
    if (!replay && rejectOnFailure && !this.connected) throw new DeviceUnavailable(503);
    const msg = JSON.stringify({ ...data, seq: this.flow.sent + 1 });
    if (tooLarge(msg)) throw Error("Device message exceeds 96 MiB");
    const action = this.flow.step(
      K.CH_SEND,
      settings ? K.CH_SETTINGS : replay ? K.CH_DURABLE : K.CH_EPHEMERAL,
    );
    if (action < 0) throw Error("Channel window full");
    const seq = this.flow.sent;
    this.outbox.set(seq, msg);
    if (action === K.CH_PLACEHOLDER) this.discard(seq);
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
      connectionScoped(method)
        ? { replay: false, rejectOnFailure: true }
        : { ...options, settings: !!this.registration && method === "settings" },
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
      const seq = this.flow.sent;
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
    const connected = this.connected;
    this.flow.step(K.CH_DROP);
    if (connected) this.change(false, false);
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
    this.deferred.length = 0;
  }
  close(graceful = false) {
    this.disconnect(graceful);
    this.link.step(K.LINK_STOP);
    this.flow.step(K.CH_CLEAR);
    this.peer = undefined;
    this.clear();
  }
}
