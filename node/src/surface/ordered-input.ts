import { InputOrder } from "agent-team-wire/kernel/machines";
import { INPUT_ARRIVE, INPUT_REJECT, INPUT_REVOKE } from "agent-team-wire/kernel/bindings";

// One mailbox per lease. The kernel owns the reorder window. Only contiguous
// payloads enter the driver's serial executor, and cancellation bypasses both.
export class OrderedInput {
  private readonly order = new InputOrder();
  private readonly pending = new Map<number, { submit(): void; cancel(): void }>();

  accept(seq: number, submit: () => Promise<void>): Promise<void> {
    const before = this.order.through;
    if (this.order.step(INPUT_ARRIVE, seq) === INPUT_REJECT)
      return Promise.reject(Error("Duplicate or out-of-window surface input"));
    return new Promise((resolve, reject) => {
      this.pending.set(seq, {
        submit: () => resolve(submit()),
        cancel: () => reject(Error("Surface control lease ended")),
      });
      for (let n = before + 1; n <= this.order.through; n++) {
        const next = this.pending.get(n)!;
        this.pending.delete(n);
        next.submit();
      }
    });
  }

  close() {
    this.order.step(INPUT_REVOKE);
    for (const item of this.pending.values()) item.cancel();
    this.pending.clear();
  }
}
