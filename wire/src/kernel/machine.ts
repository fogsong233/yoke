import type { DeviceKernel } from "./bindings";
import { kernel } from "./runtime";

function integer(value: number) {
  if (!Number.isSafeInteger(value)) throw new RangeError("Invalid kernel input");
  return BigInt(value);
}

// Each session keeps an independent snapshot. No asynchronous operation or
// host callback can interleave the copy, transition and readback.
export abstract class Machine {
  private readonly state: BigInt64Array;
  constructor(
    private readonly method: keyof DeviceKernel & `step${string}`,
    fields: number,
  ) {
    this.state = new BigInt64Array(fields);
  }

  protected field(index: number) {
    return Number(this.state[index]);
  }

  step(event: number, a = 0, b = 0, c = 0, d = 0) {
    if (event !== (event | 0)) throw new RangeError("Invalid kernel event");
    const core = kernel();
    const args = [integer(a), integer(b), integer(c), integer(d)] as const;
    const view = new BigInt64Array(core.memory.buffer, core.scratch(), this.state.length);
    view.set(this.state);
    const result = core[this.method](event, ...args);
    this.state.set(view);
    return result;
  }
}
