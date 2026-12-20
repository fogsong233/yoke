import type { Block } from "agent-team-wire/transport/peer";
import { LinkLost } from "agent-team-wire/transport/route";
import { PeerSession } from "agent-team-wire/transport/session";
import type { RtcCommand, RtcResponse } from "agent-team-wire/protocol/transfer";
import { nodeRtc } from "./rtc";

type Exchange = (request: Block) => Promise<Block>;

export class FilePeer {
  private session = new PeerSession(nodeRtc, (request) => this.exchange(request));
  private last?: { request: Block; response: Block };
  private readonly lifetime = new AbortController();
  constructor(
    private readonly writing: boolean,
    private readonly advance: Exchange,
  ) {}

  close() {
    this.lifetime.abort(new LinkLost());
    this.session.close();
    this.last = undefined;
  }

  get signal() {
    return this.lifetime.signal;
  }

  async exchange(request: Block) {
    this.signal.throwIfAborted();
    if (this.writing !== !!request.data.length) throw new LinkLost();
    // The other route can lose the receipt after the receiver has advanced its hash.
    if (this.last?.request.offset === request.offset) {
      if (!Buffer.from(request.data).equals(this.last.request.data))
        throw new Error("Transfer retry mismatch");
      return this.last.response;
    }
    const response = await this.advance(request);
    this.signal.throwIfAborted();
    this.last = { request, response };
    return response;
  }

  async command(q: RtcCommand, local?: FilePeer): Promise<RtcResponse> {
    if (this.signal.aborted) throw new Error("Unknown or expired transfer");
    if (q.op === "local") {
      if (!local || this.writing || !local.writing) throw Error("Invalid local delivery");
      return this.push(q.offset, (offset, data) => local.exchange({ offset, data }));
    }
    if (q.op === "answer" && this.writing) throw Error("Invalid peer negotiation");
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

  async push(
    offset: number,
    send: (offset: number, data: Uint8Array) => Promise<Block>,
  ): Promise<RtcResponse> {
    if (this.writing) throw Error("Invalid peer delivery");
    const { data, tag: sha256 } = await this.exchange({ offset, data: new Uint8Array() });
    if (data.length) {
      const reply = await send(offset, data);
      if (reply.offset !== offset || reply.data.length || reply.tag)
        throw Error("Unexpected peer receipt");
    }
    return { op: "sent", offset: offset + data.length, sha256 };
  }
}
