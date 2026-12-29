import { PeerFailure } from "agent-team-wire/protocol/failure";
import { createHash } from "node:crypto";
import { peerClientId } from "agent-team-wire/transport/pool-signal";

export type BrowserSession = { id: string; allowed: () => boolean; shared?: true };
export type BrowserAccess = { session: BrowserSession; page?: string };

export function browserAccess(
  session: BrowserSession,
  raw: string | string[] | null | undefined,
): BrowserAccess {
  if (raw == null) return { session };
  const page = peerClientId.safeParse(raw);
  if (!page.success) throw Error("Invalid peer page identifier");
  return { session, page: page.data };
}

export function scoped(access: BrowserAccess) {
  return !!access.page || !access.session.shared;
}

export function browserPrincipal(access: BrowserAccess, device: string) {
  if (!scoped(access)) return;
  return createHash("sha256")
    .update(JSON.stringify(["browser-transfer-v1", access.session.id, access.page, device]))
    .digest("hex");
}

export function assertBrowserAccess(access: BrowserAccess) {
  if (!access.session.allowed()) throw new PeerFailure("denied", "Transfer access revoked");
}
