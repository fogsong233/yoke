import { InputOrder } from "agent-team-wire/kernel/machines";
import {
  INPUT_ARRIVE,
  INPUT_REJECT,
  INPUT_REVOKE,
  INPUT_DONE,
  INPUT_TAKE,
  INPUT_COMMIT,
  INPUT_CHECK,
  INPUT_OVERFLOW,
  INPUT_STALE,
} from "agent-team-wire/kernel/bindings";

export class InputFailure extends Error {
  constructor(
    readonly status: "reset" | "stale" | "duplicate",
    message: string,
  ) {
    super(message);
  }
}

// One mailbox per lease. The kernel owns the reorder window. Only contiguous
// payloads enter the driver's serial executor, and cancellation bypasses both.
export class OrderedInput {
  private readonly order = new InputOrder();
  private readonly pending = new Map<number, { submit(): void; cancel(): void }>();

  accept(seq: number, submit: () => Promise<void>): Promise<void> {
    const action = this.order.step(INPUT_ARRIVE, seq);
    if (action === INPUT_OVERFLOW) throw new InputFailure("reset", "Surface input window exceeded");
    if (action === INPUT_REJECT)
      return Promise.reject(new InputFailure("duplicate", "Duplicate surface input"));
    return new Promise((resolve, reject) => {
      this.pending.set(seq, {
        submit: () =>
          resolve(
            submit().finally(() => {
              if (this.order.step(INPUT_DONE, seq) === INPUT_COMMIT) this.drain();
            }),
          ),
        cancel: () => reject(Error("Surface control lease ended")),
      });
      this.drain();
    });
  }

  check(seq: number, original: number, current: number, stale: boolean) {
    const action = this.order.step(INPUT_CHECK, seq, original, current, Number(stale));
    if (action === INPUT_STALE) throw new InputFailure("stale", "Surface geometry changed");
    if (action !== INPUT_COMMIT) throw Error("Surface control lease ended");
  }

  private drain() {
    if (this.order.step(INPUT_TAKE) !== INPUT_COMMIT) return;
    const seq = this.order.running;
    const next = this.pending.get(seq)!;
    this.pending.delete(seq);
    next.submit();
  }

  close() {
    this.order.step(INPUT_REVOKE);
    for (const item of this.pending.values()) item.cancel();
    this.pending.clear();
  }
}
