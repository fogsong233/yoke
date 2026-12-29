import type { Backend } from "agent-team-wire/presets";
import { modelOption } from "agent-team-wire/protocol/device";
import type { AgentEntry } from "../workspace/workspace";

// Multiple devices, models and account aliases may all spend the same login's
// quota. Only distinct, known session backends can start independently.
// A legacy or unrecognized backend must be spaced from every other start.
export class StartSlots {
  private slots: Array<{ at: number; backend?: Backend }> = [];

  constructor(private readonly spacing: number) {}

  take(earliest: number, agent?: AgentEntry | null): number {
    const backend = modelOption.shape.backend.safeParse(
      agent?.session.getState().config.backend,
    ).data;
    const now = Date.now();
    const cutoff = now - this.spacing;
    if (this.slots[0]?.at <= cutoff) this.slots = this.slots.filter((s) => s.at > cutoff);

    // Keep reservations in time order so a distant retry leaves earlier gaps free.
    let at = now + earliest;
    for (const slot of this.slots) {
      if (at <= slot.at - this.spacing) break;
      if (backend && slot.backend && backend !== slot.backend) continue;
      at = Math.max(at, slot.at + this.spacing);
    }
    const next = this.slots.findIndex((s) => s.at > at);
    if (next < 0) this.slots.push({ at, backend });
    else this.slots.splice(next, 0, { at, backend });
    return at - now;
  }
}
