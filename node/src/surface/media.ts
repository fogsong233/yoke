import type { SurfacePeerBinding } from "agent-team-wire/protocol/surface";
import { sameOwner } from "agent-team-wire/transport/peer-owner";
import type { DeviceLink } from "agent-team-wire/transport/device-pool";
import type { BlockChannel } from "agent-team-wire/transport/peer";

type SurfaceStream = ReturnType<DeviceLink["stream"]>;

export class SurfaceMedia {
  private frame?: Uint8Array;
  private overlay?: Uint8Array;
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

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.frame = this.overlay = undefined;
    this.lifetime.abort();
    this.stream.close();
  }

  private async flush() {
    this.sending = true;
    try {
      const channel = await this.ready;
      while (!this.closed) {
        const packet = this.overlay ?? this.frame;
        if (!packet) break;
        if (this.overlay) this.overlay = undefined;
        else this.frame = undefined;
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
