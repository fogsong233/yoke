import type { SurfacePeerBinding } from "yoke-wire/protocol/surface";
import { sameOwner } from "yoke-wire/transport/peer-owner";
import type { DeviceLink } from "yoke-wire/transport/device-pool";
import type { BlockChannel } from "yoke-wire/transport/peer";

type SurfaceStream = ReturnType<DeviceLink["stream"]>;

export class SurfaceMedia {
  readonly isVideo: boolean;
  private frame?: Uint8Array;
  private overlay?: Uint8Array;
  private readonly receipts: Array<{ packet: Uint8Array; coalesceKey?: string }> = [];
  private sending = false;
  private closed = false;
  private readonly deadline: ReturnType<typeof setTimeout>;
  private readonly ready: SurfaceStream["ready"];

  private readonly lifetime = new AbortController();
  constructor(
    private readonly stream: SurfaceStream,
    private readonly binding: SurfacePeerBinding,
    startVideo?: (channel: BlockChannel, signal: AbortSignal) => Promise<void>,
  ) {
    this.isVideo = Boolean(startVideo);
    this.deadline = setTimeout(() => this.close(), 6000);
    this.deadline.unref();
    this.ready = stream.ready.then(async (channel) => {
      clearTimeout(this.deadline);
      if (!this.closed && startVideo) await startVideo(channel, this.lifetime.signal);
      return channel;
    });
    void this.ready.catch(() => this.close());
  }

  matches(binding?: SurfacePeerBinding) {
    return (
      !!binding &&
      sameOwner(binding.owner, this.binding.owner) &&
      binding.link === this.binding.link
    );
  }

  push(packet: Uint8Array, frame: boolean) {
    if (this.closed) return;
    if (frame) this.frame = packet;
    else this.overlay = packet;
    if (!this.sending) void this.flush();
  }

  pushReceipt(packet: Uint8Array, coalesceKey?: string) {
    if (this.closed) return;
    if (
      coalesceKey !== undefined &&
      this.receipts.length > 0 &&
      this.receipts[this.receipts.length - 1].coalesceKey === coalesceKey
    ) {
      this.receipts[this.receipts.length - 1] = { packet, coalesceKey };
    } else {
      if (this.receipts.length >= 64) this.receipts.shift();
      this.receipts.push({ packet, coalesceKey });
    }
    if (!this.sending) void this.flush();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.frame = this.overlay = undefined;
    this.receipts.length = 0;
    this.lifetime.abort();
    this.stream.close();
  }

  private async flush() {
    this.sending = true;
    try {
      const channel = await this.ready;
      while (!this.closed) {
        let packet: Uint8Array | undefined;
        if (this.receipts.length) packet = this.receipts.shift()!.packet;
        else if (this.overlay) {
          packet = this.overlay;
          this.overlay = undefined;
        } else if (this.frame) {
          packet = this.frame;
          this.frame = undefined;
        } else break;
        const receipt = await channel.exchange(0, packet, true);
        if (receipt.data.length || receipt.tag) {
          this.close();
          return;
        }
      }
    } catch {
      this.close();
    } finally {
      this.sending = false;
    }
  }
}
