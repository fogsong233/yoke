import { DEFAULT_TURN_IDLE_TIMEOUT_MS, type DriverLaunchOptions } from "./session";

/** The idle window a driver arms on BaseTurnHandle.watch for one turn. */
export function turnIdleTimeout(launch: DriverLaunchOptions): number {
  return launch.turnIdleTimeoutMs ?? DEFAULT_TURN_IDLE_TIMEOUT_MS;
}

export function idleTimeoutMessage(idleMs: number): string {
  const seconds = Math.round(idleMs / 1000);
  const span = seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} seconds`;
  return `The harness showed no activity for ${span}, so the turn was stopped.`;
}
