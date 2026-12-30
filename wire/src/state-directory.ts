import { STATE_COMPATIBLE, STATE_CONFLICT, STATE_EXISTING, STATE_NEW } from "./kernel/bindings";
import { kernel } from "./kernel/runtime";
import { currentState, legacyState } from "./state-names";

export function stateLayout(current: boolean, legacy: boolean) {
  const kind = kernel().stateLayout(Number(current), Number(legacy));
  switch (kind) {
    case STATE_NEW:
      return { kind: "new", name: currentState } as const;
    case STATE_EXISTING:
      return { kind: "current", name: currentState } as const;
    case STATE_COMPATIBLE:
      return { kind: "legacy", name: legacyState } as const;
    case STATE_CONFLICT:
      return { kind: "conflict" } as const;
    default:
      throw Error("Invalid state directory layout");
  }
}
