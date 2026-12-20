import { spawn } from "child_process";
import { Socket } from "node:net";
import { createInterface } from "node:readline";

export interface RpcError {
  code?: number;
  message: string;
}

export interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export class RpcRequestError extends Error {
  constructor(
    readonly method: string,
    readonly error: RpcError,
  ) {
    super(error.message);
  }
}

export interface Transport {
  write(msg: RpcMessage): void;
  onMessage(cb: (msg: RpcMessage) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
  readonly pid?: number;
  readonly exited?: Promise<void>;
  drainLog?(): void;
}

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  versioned?: boolean;
  label?: string;
  onStderr?: (chunk: string) => void;
}

export function spawnJsonRpc(
  command: string,
  args: readonly string[],
  options: ProcessOptions = {},
): Transport & { readonly exited: Promise<void> } {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    throw new Error("Use an executable or Node.js with its script entrypoint for Windows stdio");
  }
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const listeners = new Set<(message: RpcMessage) => void>();
  const closers = new Set<(reason: string) => void>();
  let reason: string | undefined;
  let stderr = "";
  let stopping = false;
  const end = (message: string) => {
    if (reason !== undefined) return;
    reason = message;
    for (const listener of closers) listener(reason);
    closers.clear();
    listeners.clear();
  };
  const readStderr = (chunk: string) => {
    stderr = (stderr + chunk).slice(-2_000);
    options.onStderr?.(chunk);
  };
  child.stderr.setEncoding("utf8").on("data", readStderr);
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on("error", (error: Error) => end(error.message));
  }
  lines.on("error", (error) => end(error.message));
  lines.on("line", (line) => {
    let msg: RpcMessage;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed;
    } catch {
      return;
    }
    for (const listener of listeners) listener(msg);
  });
  child.on("error", (error) => end(error.message));
  let finishExit!: () => void;
  const exited = new Promise<void>((resolve) => {
    finishExit = resolve;
  });
  let finished = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (finished) return;
    finished = true;
    lines.close();
    child.stderr.off("data", readStderr);
    // Descendants that inherited a pipe can keep writing after the harness exits.
    for (const stream of [child.stdout, child.stderr]) {
      stream.resume();
      if (stream instanceof Socket) stream.unref();
    }
    const tail = stderr.trim().split("\n").at(-1);
    end(`${options.label ?? command} exited (${code ?? signal})${tail ? `: ${tail}` : ""}`);
    finishExit();
  };
  child.once("close", finish);
  child.once("exit", (code, signal) => {
    if (stopping) finish(code, signal);
    else {
      const timer = setTimeout(finish, 250, code, signal);
      timer.unref();
      void exited.then(() => clearTimeout(timer));
    }
  });
  return {
    get pid() {
      return child.pid;
    },
    exited,
    write(message) {
      if (reason !== undefined || stopping) return;
      child.stdin.write(
        JSON.stringify(options.versioned ? { jsonrpc: "2.0", ...message } : message) + "\n",
      );
    },
    onMessage: (listener) => listeners.add(listener),
    onClose(listener) {
      if (reason === undefined) closers.add(listener);
      else listener(reason);
    },
    close() {
      if (stopping) return;
      stopping = true;
      child.stdin.end();
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(child.exitCode, child.signalCode);
        return;
      }
      if (child.pid === undefined) return;
      child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 5_000);
      timer.unref();
      void exited.then(() => clearTimeout(timer));
    },
  };
}

interface RpcHandlers {
  notification?: (method: string, params: Record<string, unknown>) => void;
  request?: (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  close?: (reason: string) => void;
  replyWhileClosing?: boolean;
}

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  cancel?: (id: number) => void;
}

export class JsonRpcClient {
  private nextId = 0;
  private readonly pending = new Map<number, (message: RpcMessage | Error) => void>();
  private readonly controller = new AbortController();
  closed: string | null = null;

  get exited(): Promise<void> | undefined {
    return this.transport.exited;
  }

  constructor(
    private readonly transport: Transport,
    handlers: RpcHandlers = {},
  ) {
    let transportClosed = false;
    transport.onMessage((message) => {
      if (transportClosed || (this.closed !== null && !handlers.replyWhileClosing)) return;
      const { id, method } = message;
      if (typeof method === "string") {
        const params = asRecord(message.params);
        if (id == null) handlers.notification?.(method, params);
        else {
          const request = handlers.request;
          if (!request) {
            transport.write({ id, error: { code: -32601, message: "Method not found" } });
            return;
          }
          const handle = async () => request(method, params, this.controller.signal);
          void handle().then(
            (result) => transport.write({ id, result }),
            (error: unknown) =>
              transport.write({ id, error: { code: -32603, message: errorMessage(error) } }),
          );
        }
      } else if (typeof id === "number") this.pending.get(id)?.(message);
    });
    transport.onClose((reason) => {
      transportClosed = true;
      this.end(reason);
      handlers.close?.(reason);
    });
  }

  request<T>(method: string, params: unknown, options: RequestOptions = {}): Promise<T> {
    if (this.closed !== null) return Promise.reject(new Error(this.closed));
    const { signal, timeoutMs, cancel } = options;
    if (signal?.aborted) return Promise.reject(new Error(errorMessage(signal.reason)));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const settle = (message: RpcMessage | Error) => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (message instanceof Error) reject(message);
        else if (message.error) reject(new RpcRequestError(method, message.error));
        else resolve(message.result as T);
      };
      const abort = () => {
        settle(new Error(errorMessage(signal?.reason)));
        cancel?.(id);
      };
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              settle(new Error(`${method} timed out`));
              cancel?.(id);
            }, timeoutMs);
      this.pending.set(id, settle);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.transport.write({ id, method, params });
      } catch (error) {
        settle(new Error(errorMessage(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed === null) {
      this.transport.write({ method, ...(params !== undefined && { params }) });
    }
  }

  close(): void {
    this.end("Connection closed");
    this.transport.close();
  }

  private end(reason: string): void {
    if (this.closed !== null) return;
    this.closed = reason;
    const error = new Error(reason);
    this.controller.abort(error);
    for (const pending of this.pending.values()) pending(error);
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
