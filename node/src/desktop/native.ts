import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { linuxHelper } from "./linux";
import { windowsHelper } from "./windows";

export const maxFrameBytes = 254 * 1024;
const maxVideoBytes = 1280 * 800 * 4;
const maxHeaderBytes = 128 * 1024;
const dimension = z.int().min(1).max(16384);
export const sizeSchema = z.object({ width: dimension, height: dimension });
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
  bytes: z.int().min(0).max(maxVideoBytes).default(0),
  error: z.string().max(256).optional(),
  stop: z.boolean().optional(),
});

export type NativeReply = { header: unknown; data: Buffer };
export type NativeRequest =
  | { op: "size" | "up" }
  | { op: "rgba"; width: number; height: number }
  | { op: "capture"; maxWidth: number; quality: number; semantics: boolean }
  | { op: "move" | "down"; x: number; y: number }
  | { op: "click"; x: number; y: number; button: string }
  | { op: "scroll"; x: number; y: number; dx: number; dy: number }
  | { op: "key"; key: string; modifiers: string[] }
  | { op: "text"; text: string };
export interface NativeDesktop {
  exchange(request: NativeRequest): Promise<NativeReply>;
  close(): Promise<void>;
}

// One in-flight request. Headers are UTF-8 JSON lines. Image bytes follow directly
// so a frame never has to be encoded into JSON, written to disk or sent via TCP.
class ProcessDesktop implements NativeDesktop {
  private pending?: {
    limit: number;
    resolve: (reply: NativeReply) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  };
  private buffer: Buffer = Buffer.alloc(0);
  private header?: { value: unknown; data: Buffer; offset: number };
  private closed = false;
  private readonly exited: Promise<void>;

  constructor(
    private child: ChildProcessWithoutNullStreams,
    private disconnected: (emergency: boolean) => void,
  ) {
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.receive(chunk);
      } catch {
        this.stop("Invalid desktop helper reply");
      }
    });
    // The helper returns safe errors via its protocol. Avoid logging shell
    // diagnostics which can contain paths, window names or private input.
    child.stderr.resume();
    const failed = () =>
      this.stop(
        "Desktop helper unavailable. Check the graphical session and desktop dependencies.",
      );
    child.once("error", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    child.once("close", failed);
  }

  private receive(chunk: Buffer) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (!this.closed && this.buffer.length) {
      if (!this.header) {
        const newline = this.buffer.indexOf(10);
        if (newline < 0 && this.buffer.length <= maxHeaderBytes) return;
        if (newline < 0 || newline > maxHeaderBytes) throw Error("Invalid header");
        const value: unknown = JSON.parse(this.buffer.toString("utf8", 0, newline));
        const { bytes, stop, error } = headerSchema.parse(value);
        this.buffer = this.buffer.subarray(newline + 1);
        if (stop) return this.stop(error ?? "Desktop stopped locally", true);
        const pending = this.pending;
        if (!pending) throw Error("Unsolicited reply");
        if (error) {
          clearTimeout(pending.timer);
          this.pending = undefined;
          pending.reject(Error(error));
          continue;
        }
        if (bytes > pending.limit) throw Error("Desktop reply too large");
        // The native RTC converter expects a tightly packed ArrayBuffer.
        // Copy each pipe chunk only once, even for a multi-megabyte frame.
        this.header = { value, data: Buffer.allocUnsafeSlow(bytes), offset: 0 };
      }
      const { value, data, offset } = this.header;
      const copied = this.buffer.copy(data, offset, 0, data.length - offset);
      this.buffer = this.buffer.subarray(copied);
      this.header.offset += copied;
      if (this.header.offset < data.length) return;
      const pending = this.pending;
      if (!pending) throw Error("Unexpected data");
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.resolve({ header: value, data });
      this.header = undefined;
    }
  }

  exchange(request: NativeRequest) {
    return new Promise<NativeReply>((resolve, reject) => {
      if (this.closed) throw Error("Desktop disconnected");
      if (this.pending) throw Error("Desktop helper busy");
      const timer = setTimeout(
        () => this.stop("Desktop helper timed out"),
        request.op === "size" ? 90_000 : 8000,
      );
      timer.unref();
      this.pending = {
        resolve,
        reject,
        timer,
        limit: request.op === "rgba" ? request.width * request.height * 4 : maxFrameBytes,
      };
      this.child.stdin.write(JSON.stringify(request) + "\n");
    });
  }

  private stop(reason: string, emergency = false) {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(Error(reason));
      this.pending = undefined;
    }
    this.buffer = Buffer.alloc(0);
    this.header = undefined;
    // EOF lets the helper release any pressed mouse button and end portal sharing.
    this.child.stdin.end();
    if (this.child.exitCode === null && this.child.signalCode === null) {
      const kill = setTimeout(() => this.child.kill(), 750);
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

const powershell = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const python = "/usr/bin/python3";
export function desktopAvailable(): boolean {
  if (process.platform === "win32")
    return process.env.SESSIONNAME?.toLowerCase() !== "services" && existsSync(powershell);
  if (process.platform !== "linux" || !existsSync(python)) return false;
  const { XDG_SESSION_TYPE, DISPLAY, WAYLAND_DISPLAY } = process.env;
  return XDG_SESSION_TYPE === "wayland" || WAYLAND_DISPLAY
    ? !!WAYLAND_DISPLAY && !!process.env.XDG_RUNTIME_DIR
    : !!DISPLAY;
}

export function startDesktopHelper(disconnected: (emergency: boolean) => void): NativeDesktop {
  if (!desktopAvailable()) throw Error("Interactive desktop unavailable");
  const win = process.platform === "win32";
  const startup = win
    ? "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); " +
      "$source=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())); " +
      "$wpf=[IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(),'WPF'); " +
      "Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Drawing','System.Web.Extensions', " +
      "(Join-Path $wpf 'WindowsBase.dll'),(Join-Path $wpf 'UIAutomationClient.dll'),(Join-Path $wpf 'UIAutomationTypes.dll'); " +
      "[YokeDesktop]::Run()"
    : "import sys,base64;exec(compile(base64.b64decode(sys.stdin.buffer.readline()),'<yoke-desktop>','exec'))";
  const child = spawn(
    win ? powershell : python,
    win
      ? ["-NoLogo", "-NonInteractive", "-NoProfile", "-Command", startup]
      : ["-I", "-u", "-c", startup],
    { windowsHide: true, cwd: win ? process.env.SystemRoot : "/" },
  );
  const host = new ProcessDesktop(child, disconnected);
  child.stdin.write(Buffer.from(win ? windowsHelper : linuxHelper).toString("base64") + "\n");
  return host;
}
