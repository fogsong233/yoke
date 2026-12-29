import { DevicePool } from "agent-team-wire/transport/device-pool";
import { nodeRtc } from "./rtc";

// Files and live surfaces share a connection pool for one device session.
const pools = new WeakMap<AbortSignal, DevicePool>();
export function devicePeerPool(scope: AbortSignal) {
  let pool = pools.get(scope);
  if (!pool) pools.set(scope, (pool = new DevicePool(nodeRtc, scope)));
  return pool;
}
