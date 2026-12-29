import type { MultiplexPeer } from "./multiplex";
import type { Block, BlockChannel } from "./peer";
import { untilAborted, type PeerPool } from "./pool";
import { LinkLost, type StatusCallback } from "./route";

export function channelClient<
  P extends Pick<MultiplexPeer, "route" | "available" | "close" | "open">,
>(
  lease: ReturnType<PeerPool<unknown, P>["acquire"]>,
  bind: (path: P, label: string, signal: AbortSignal, close: () => void) => Promise<void>,
  signal: AbortSignal,
  changed?: StatusCallback,
) {
  let bound: { path: P; channel: BlockChannel; lifetime: AbortController } | undefined;
  let closed = false;

  function check() {
    signal.throwIfAborted();
    if (closed) throw new LinkLost();
  }
  function detach() {
    const current = bound;
    bound = undefined;
    current?.lifetime.abort(new LinkLost());
    current?.channel.close();
  }

  function close() {
    closed = true;
    signal.removeEventListener("abort", close);
    detach();
    lease.close();
  }

  async function open(path: P) {
    detach();
    check();
    const id = peerId();
    const lifetime = new AbortController();
    const active = AbortSignal.any([lifetime.signal, signal]);
    const channel = path.open(id, () => lifetime.abort(new LinkLost()));
    bound = { path, channel, lifetime };
    // Native RTC can open the sending channel before the receiving handler is installed.
    await untilAborted(
      bind(path, id, active, () => channel.close()),
      active,
    );
    return channel;
  }

  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  async function exchangeWindow(blocks: readonly Block[]) {
    for (let attempt = 0; ; attempt++) {
      check();
      const path = await lease.ready(changed, signal);
      check();
      try {
        const channel =
          bound?.path === path && bound.channel.available ? bound.channel : await open(path);
        return await channel.exchangeWindow(blocks);
      } catch (error) {
        detach();
        check();
        if (!(error instanceof LinkLost) || attempt >= 1) throw error;
      }
    }
  }
  return {
    close,
    exchangeWindow,
    async exchange(offset: number, data: Uint8Array = new Uint8Array(0)) {
      return (await exchangeWindow([{ offset, data }]))[0];
    },
  };
}

export function peerId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
