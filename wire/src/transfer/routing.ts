import { RELAY } from "../kernel/bindings";
import { kernel } from "../kernel/runtime";
import { GatewayUnavailable, PeerFailure } from "../transport/route";

export function startRoute(
  size: number,
  peer: boolean,
  cooling: boolean,
  local = false,
  peerOnly = false,
) {
  if ((size | 0) !== size || size < 0) throw Error("Invalid file size");
  return kernel().startRoute(
    size,
    Number(peer),
    Number(local),
    Number(cooling),
    Number(peerOnly),
    1,
  );
}

// Pooled connections and AdaptivePath already try both direct and TURN.
export function recoverRoute(error: unknown, resume: boolean, peerOnly = false) {
  const retryable =
    error instanceof GatewayUnavailable ||
    (error instanceof PeerFailure &&
      (error.code === "link_lost" ||
        error.code === "channel_lost" ||
        error.code === "capacity" ||
        error.code === "relay_unavailable"));
  return kernel().recoverRoute(RELAY, Number(retryable), Number(resume), 1, Number(peerOnly));
}
