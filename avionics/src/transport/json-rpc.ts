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
  close(graceful?: boolean): void;
  readonly pid?: number;
  readonly exited?: Promise<void>;
  drainLog?(): void;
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
  activity?: () => void;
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
  private incoming = 0;
  closed: string | null = null;

  get hasPendingWork(): boolean {
    return this.pending.size > 0 || this.incoming > 0;
  }

  get exited(): Promise<void> | undefined {
    return this.transport.exited;
  }

  constructor(
    private readonly transport: Transport,
    handlers: RpcHandlers = {},
  ) {
    let transportClosed = false;
    const connected = () =>
      !transportClosed && (this.closed === null || handlers.replyWhileClosing);
    const reply = (message: RpcMessage) => {
      if (!connected()) return;
      try {
        transport.write(message);
      } catch (error) {
        this.end(errorMessage(error));
        transport.close();
      }
    };
    transport.onMessage((message) => {
      if (!connected()) return;
      const { id, method } = message;
      if (typeof method === "string") {
        const params = asRecord(message.params);
        if (id == null) {
          handlers.notification?.(method, params);
          handlers.activity?.();
        } else {
          const request = handlers.request;
          if (!request) {
            reply({ id, error: { code: -32601, message: "Method not found" } });
            return;
          }
          this.incoming++;
          const handle = async () => {
            try {
              const result = await request(method, params, this.controller.signal);
              reply({ id, result });
            } catch (error) {
              const code = error instanceof RpcRequestError ? error.error.code : undefined;
              reply({ id, error: { code: code ?? -32603, message: errorMessage(error) } });
            } finally {
              this.incoming--;
              handlers.activity?.();
            }
          };
          void handle();
        }
      } else if (typeof id === "number") {
        this.pending.get(id)?.(message);
        handlers.activity?.();
      }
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

  close(graceful = false): void {
    this.end("Connection closed");
    this.transport.close(graceful);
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
