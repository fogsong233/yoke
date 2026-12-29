import { InputSender } from "agent-team-wire/kernel/machines";
import * as K from "agent-team-wire/kernel/bindings";
import type { SurfaceInputReceipt } from "agent-team-wire/protocol/surface";
import type { SurfaceAction } from "./types";

type Packet = Extract<SurfaceAction, { type: "surface_human_input" }>;
type Payload = Pick<Packet, "input" | "geometryEpoch">;

export class InputWindow {
  private readonly sender = new InputSender();
  private readonly queue: Payload[] = [];
  private timeout?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly leaseId: string,
    private readonly send: (packet: Packet) => boolean,
    private readonly reset: () => void,
  ) {}

  submit(payload: Payload) {
    switch (this.sender.step(K.INPUT_READY, this.queue.length)) {
      case K.INPUT_COMMIT:
        return this.write(payload);
      case K.INPUT_HOLD:
        this.queue.push(payload);
        return true;
      case K.INPUT_OVERFLOW:
        this.reset();
    }
    return false;
  }

  receipt({ leaseId, inputSeq, status }: SurfaceInputReceipt) {
    if (this.leaseId !== leaseId || this.sender.closed) return;
    if (status === "reset") return this.reset();
    if (this.sender.step(K.INPUT_ACK, inputSeq) !== K.INPUT_COMMIT) return;
    clearTimeout(this.timeout);
    this.timeout = undefined;
    while (this.queue.length && this.sender.step(K.INPUT_READY) === K.INPUT_COMMIT) {
      if (!this.write(this.queue.shift()!)) return this.reset();
    }
    this.arm();
  }

  private write(payload: Payload) {
    const inputSeq = this.sender.through + 1;
    if (!this.send({ type: "surface_human_input", leaseId: this.leaseId, inputSeq, ...payload }))
      return false;
    if (this.sender.step(K.INPUT_SENT, inputSeq) !== K.INPUT_COMMIT) return false;
    this.arm();
    return true;
  }

  private arm() {
    if (this.timeout === undefined && this.sender.through > this.sender.completed)
      this.timeout = setTimeout(this.reset, K.INPUT_TIMEOUT_MS);
  }

  close() {
    clearTimeout(this.timeout);
    this.queue.length = 0;
    this.sender.step(K.INPUT_REVOKE);
  }
}
