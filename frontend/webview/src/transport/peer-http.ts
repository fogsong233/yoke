import { readPeerFailure } from "agent-team-wire/transport/route";

export async function responseFailure(response: Response, fallback?: string) {
  // Losing the body cannot turn a known HTTP refusal into a retryable network error.
  const body: unknown = await response.json().catch(() => null);
  return readPeerFailure(response.status, body, fallback);
}
