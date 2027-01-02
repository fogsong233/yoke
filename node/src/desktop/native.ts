import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { IceServer, Route } from "yoke-wire/transport/route";
import type { SurfaceRegion } from "yoke-wire/protocol/surface";

export interface VideoOffer {
  sdp: string;
  route: Route;
  servers: IceServer[];
  width: number;
  height: number;
  fps?: number;
}

export const maxFrameBytes = 254 * 1024;
const maxHeaderBytes = 128 * 1024;
const dimension = z.int().min(1).max(16384);
export const sizeSchema = z.object({
  width: dimension,
  height: dimension,
  pointerModifiers: z.boolean().optional(),
});
export const frameSchema = sizeSchema.extend({
  elements: z
    .array(
      sizeSchema.extend({
        role: z.string().max(128),
        name: z.string().max(256),
        x: z.int().nonnegative(),
        y: z.int().nonnegative(),
      }),
    )
    .max(80)
    .optional(),
});
const headerSchema = z.object({
  id: z.int().nonnegative(),
  bytes: z.int().min(0).max(maxFrameBytes).default(0),
  error: z.string().max(256).optional(),
  stop: z.boolean().optional(),
});

export type NativeReply = { header: unknown; data: Buffer };
export type NativeRequest =
  | { op: "size" }
  | { op: "up"; x?: number; y?: number }
  | { op: "video"; viewer: number; offer: VideoOffer }
  | { op: "unwatch"; viewer: number }
  | { op: "capture"; maxWidth: number; quality: number; semantics: boolean; region?: SurfaceRegion }
  | { op: "move"; x: number; y: number }
  | { op: "down"; x: number; y: number; button?: string; modifiers?: string[] }
  | { op: "click"; x: number; y: number; button: string; modifiers?: string[] }
  | { op: "scroll"; x: number; y: number; dx: number; dy: number; modifiers?: string[] }
  | { op: "key"; key: string; modifiers: string[] }
  | { op: "text"; text: string };
export interface NativeDesktop {
  exchange(request: NativeRequest, signal?: AbortSignal): Promise<NativeReply>;
  close(): Promise<void>;
}

interface Pending {
  resolve: (reply: NativeReply) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

// SDP gathering cannot hold the control queue. A reply is addressed by
// request ID and only an explicit snapshot may have an image payload.
export class ProcessDesktop implements NativeDesktop {
  private serial = 0;
  private pending = new Map<number, Pending>();
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;
  private readonly exited: Promise<void>;
  constructor(
    private child: ChildProcessWithoutNullStreams,
    private disconnected: (emergency: boolean) => void,
  ) {
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));
    const failed = () =>
      this.stop(
        "Desktop helper unavailable. Check the graphical session and desktop dependencies.",
      );
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.receive(chunk);
      } catch {
        this.stop("Invalid desktop helper reply");
      }
    });
    child.stderr.resume();
    child.once("error", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    child.once("close", failed);
  }

  private receive(chunk: Buffer) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (!this.closed && this.buffer.length) {
      const newline = this.buffer.indexOf(10);
      if (newline < 0 && this.buffer.length <= maxHeaderBytes) return;
      if (newline < 0 || newline > maxHeaderBytes) throw Error("Invalid header");
      const header: unknown = JSON.parse(this.buffer.toString("utf8", 0, newline));
      const { id, bytes, error, stop } = headerSchema.parse(header);
      if (stop) return this.stop("Desktop stopped locally", true);
      const end = newline + 1 + bytes;
      if (this.buffer.length < end) return;
      const data = this.buffer.subarray(newline + 1, end);
      this.buffer = this.buffer.subarray(end);
      const pending = this.pending.get(id);
      if (!pending) continue;
      pending.cleanup();
      if (error) pending.reject(Error(error));
      else pending.resolve({ header, data });
    }
  }

  exchange(request: NativeRequest, signal?: AbortSignal) {
    return new Promise<NativeReply>((resolve, reject) => {
      signal?.throwIfAborted();
      if (this.closed) throw Error("Desktop disconnected");
      const id = ++this.serial;
      const cleanup = () => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(Error("Desktop operation cancelled"));
      };
      const timer = setTimeout(
        () => this.stop("Desktop helper timed out"),
        request.op === "size" ? 90_000 : request.op === "video" ? 25_000 : 8000,
      );
      timer.unref();
      this.pending.set(id, { resolve, reject, cleanup });
      signal?.addEventListener("abort", abort, { once: true });
      this.child.stdin.write(JSON.stringify({ id, request }) + "\n");
    });
  }

  private stop(reason: string, emergency = false) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(Error(reason));
    }
    this.buffer = Buffer.alloc(0);
    this.child.stdin.end();
    if (this.child.exitCode === null && this.child.signalCode === null) {
      // EOF retires the native viewers and allows TURN deallocation before exit.
      const kill = setTimeout(() => this.child.kill(), 4000);
      kill.unref();
      void this.exited.then(() => clearTimeout(kill));
    }
    this.disconnected(emergency);
  }
  close() {
    this.stop("Desktop disconnected");
    return this.exited;
  }
}

const name = process.platform === "win32" ? "yoke-desktop-native.exe" : "yoke-desktop-native";
export function helperPath() {
  const configured = process.env.YOKE_DESKTOP_NATIVE;
  if (configured !== undefined) return configured ? resolve(configured) : undefined;
  const runtime = dirname(process.execPath);
  const base = dirname(resolve(process.argv[1] ?? process.execPath));
  const folders = [join(base, "bin"), join(base, "node", "bin"), join(runtime, "bin"), runtime];
  return folders
    .flatMap((folder) =>
      process.platform === "win32"
        ? [join(folder, "gstreamer", "bin", name), join(folder, name)]
        : [join(folder, name)],
    )
    .find(existsSync);
}
export function desktopAvailable(): boolean {
  const path = helperPath();
  if (!path || !existsSync(path)) return false;
  if (process.platform === "win32") return process.env.SESSIONNAME?.toLowerCase() !== "services";
  if (process.platform !== "linux") return false;
  const { XDG_SESSION_TYPE, DISPLAY, WAYLAND_DISPLAY } = process.env;
  return XDG_SESSION_TYPE === "wayland" || WAYLAND_DISPLAY
    ? !!WAYLAND_DISPLAY && !!process.env.XDG_RUNTIME_DIR
    : !!DISPLAY;
}

export function startDesktopHelper(disconnected: (emergency: boolean) => void): NativeDesktop {
  const path = helperPath();
  if (!path || !desktopAvailable()) throw Error("Interactive desktop unavailable");
  const bin = dirname(path);
  const env = { ...process.env };
  if (process.platform === "win32") {
    env.PATH = [bin, process.env.PATH].filter(Boolean).join(delimiter);
    const prefix = dirname(bin);
    const bundled = join(prefix, "lib", "gstreamer-1.0");
    const scanner = join(prefix, "libexec", "gstreamer-1.0", "gst-plugin-scanner.exe");
    if (process.env.YOKE_DESKTOP_NATIVE === undefined && existsSync(scanner)) {
      env.GST_PLUGIN_SYSTEM_PATH_1_0 = bundled;
      env.GST_PLUGIN_SCANNER_1_0 = scanner;
    }
  }
  return new ProcessDesktop(spawn(path, [], { windowsHide: true, cwd: bin, env }), disconnected);
}
