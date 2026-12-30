import { readPeerFailure } from "agent-team-wire/transport/route";

export async function responseFailure(response: Response, fallback?: string) {
  // Losing the body cannot turn a known HTTP refusal into a retryable network error.
  const text = await response.text().catch(() => null);
  if (!text?.trim()) return readPeerFailure(response.status, null, fallback);
  // Nonempty, unrecognised replies have no retry authority, including JSON null.
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = {};
  }
  return readPeerFailure(response.status, body ?? {}, fallback);
}
