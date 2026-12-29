import { TransferFailure } from "agent-team-wire/protocol/failure";
import * as K from "agent-team-wire/kernel/bindings";
import { FileDelivery, type FileSession } from "agent-team-wire/kernel/machines";
import type { Block } from "agent-team-wire/transport/peer";
import { LinkLost } from "agent-team-wire/transport/route";
import { PeerSession } from "agent-team-wire/transport/session";
import type { RtcCommand, RtcResponse } from "agent-team-wire/protocol/transfer";
import { nodeRtc } from "../transport/rtc";

type Exchange = (request: Block) => Promise<Block>;

export class FilePeer {
  private session = new PeerSession(nodeRtc, (request) => this.exchange(request));
  private current?: Promise<Block>;
  private readonly lifetime = new AbortController();
  constructor(
    private readonly flow: FileSession,
    private readonly advance: Exchange,
  ) {}

  close() {
    this.lifetime.abort(new LinkLost());
    this.session.close();
  }

  stopRtc() {
    this.session.close();
  }

  get signal() {
    return this.lifetime.signal;
  }

  async exchange(request: Block) {
    if (this.current) await this.current;
    if (this.current) throw new TransferFailure("busy");
    this.signal.throwIfAborted();
    const current = this.advance(request);
    this.current = current;
    try {
      const reply = await current;
      this.signal.throwIfAborted();
      return reply;
    } finally {
      this.current = undefined;
    }
  }

  async command(q: RtcCommand, local?: FilePeer): Promise<RtcResponse> {
    if (this.signal.aborted) throw new TransferFailure("expired");
    if (q.op === "local") {
      if (!local || this.flow.writing || !local.flow.writing) throw Error("Invalid local delivery");
      return this.push(q.offset, (offset, data) => local.exchange({ offset, data }));
    }
    if (q.op === "answer" && this.flow.writing) throw Error("Invalid peer negotiation");
    if (q.op !== "push") return this.session.command(q);
    try {
      return await this.push(q.offset, (offset, data) =>
        this.session.exchange(q.route, offset, data),
      );
    } catch (error) {
      if (error instanceof LinkLost) return { op: "lost" };
      throw error;
    }
  }

  push(
    offset: number,
    send: (offset: number, data: Uint8Array) => Promise<Block>,
  ): Promise<RtcResponse> {
    return this.pushWindow(offset, 1, async ([block]) => [await send(block.offset, block.data)]);
  }

  async pushWindow(
    offset: number,
    count: number,
    send: (blocks: Block[]) => Promise<Block[]>,
  ): Promise<RtcResponse> {
    const window = new FileDelivery();
    let action = window.step(K.FILE_DELIVER, offset, this.flow.size, count, this.flow.writing);
    const blocks: Block[] = [];
    let sha256: string | undefined;
    while (action === K.FILE_READ) {
      const block = await this.exchange({ offset: window.cursor, data: new Uint8Array(0) });
      blocks.push({ offset: block.offset, data: block.data });
      sha256 = block.tag;
      action = window.step(
        K.FILE_COMPLETE,
        block.offset,
        block.data.length,
        Number(sha256 !== undefined),
      );
    }
    if (action === K.FILE_WRITE) {
      const replies = await send(blocks);
      while (action === K.FILE_WRITE) {
        const ack = replies[window.acked];
        action = window.step(
          K.FILE_ACK,
          ack?.offset ?? -1,
          ack?.data.length ?? -1,
          Number(ack?.tag !== undefined),
          replies.length,
        );
      }
    }
    if (action === K.FILE_RECEIPT) throw Error("Unexpected peer receipt");
    if (action !== K.FILE_DONE) throw Error("Invalid peer delivery");
    return { op: "sent", offset: window.cursor, sha256 };
  }
}
