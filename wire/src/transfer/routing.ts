import { RELAY } from "../kernel/bindings";
import { kernel } from "../kernel/runtime";
import { LinkLost } from "../transport/route";

// Older centers send text errors, newer links report LinkLost. A permission,
// validation or disk error is terminal even if another route exists.
const linkFailures = new Set([
  "WebRTC connection lost",
  "WebRTC channel lost",
  "WebRTC unavailable",
  "Direct connection failed. TURN is not configured.",
  "TURN credentials unavailable",
  "Too many peer connections",
  "Peer link lost",
  "Peer negotiation failed",
  "Peer signaling unavailable",
]);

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
    error instanceof LinkLost || (error instanceof Error && linkFailures.has(error.message));
  return kernel().recoverRoute(RELAY, Number(retryable), Number(resume), 1, Number(peerOnly));
}
