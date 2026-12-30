import { vi } from "vitest";
import type { AcpMessage, AcpTransport } from "../../src";

export function pipe() {
  const readers: Array<(message: AcpMessage) => void> = [];
  const closers: Array<(reason: string) => void> = [];
  let closed = false;
  const late = vi.fn();
  const end = (side: number): AcpTransport => ({
    write(message) {
      if (closed) late(message);
      else queueMicrotask(() => readers[1 - side](structuredClone(message)));
    },
    onMessage(cb) {
      readers[side] = cb;
    },
    onClose(cb) {
      closers[side] = cb;
    },
    close() {
      if (closed) return;
      closed = true;
      for (const cb of closers) cb("disconnected");
    },
  });
  return { client: end(0), server: end(1), late };
}
