import { negotiation } from "../../transport/signal";
import { negotiate, RelayDenied } from "../../transport/center";
import { LinkLost } from "../../transport/route";
import { DeviceUnavailable } from "../../protocol/channel";
import { TRANSFER_CHUNK, transferRequest, type TransferEndpoint } from "../../protocol/transfer";

export const transferBodyLimit = 4 * Math.ceil(TRANSFER_CHUNK / 3) + 8192;

const errors = new Map<string, number>([
  ["Direct connection failed. TURN is not configured.", 503],
  ["TURN credentials unavailable", 503],
  ["File already exists", 409],
  ["Transfer busy", 409],
  ["Unexpected transfer offset", 409],
  ["Unknown or expired transfer", 410],
  ["Invalid transfer chunk", 400],
  ["Incomplete transfer", 409],
  ["Source changed", 409],
  ["Transfer checksum mismatch", 422],
  ["File exceeds transfer limit", 413],
  ["Too many transfers", 429],
  ["Expected an unlinked regular file", 400],
  ["Invalid or private transfer name", 400],
  ["Private device configuration", 403],
  ["Linked or invalid transfer directory", 403],
  ["Private or linked workspace", 403],
]);

export async function handleTransfer(
  url: URL,
  raw: Buffer,
  resolve: (workspace: string) => TransferEndpoint | undefined,
) {
  const ids = url.searchParams.getAll("ws");
  if (ids.length !== 1 || !ids[0] || [...url.searchParams.keys()].some((k) => k !== "ws"))
    return { status: 400, body: { error: "Select one workspace." } };
  try {
    const body: unknown = JSON.parse(raw.toString("utf8"));
    const signal = negotiation.safeParse(body);
    if (signal.success) {
      const peer = resolve(ids[0])?.peer;
      if (!peer) return { status: 404, body: { error: "Unknown device." } };
      return { status: 200, body: await negotiate(peer, signal.data) };
    }
    const request = transferRequest.safeParse(body);
    if (!request.success) return { status: 400, body: { error: "Invalid file transfer request." } };
    const q = request.data;
    if (q.op === "create" && q.dir.toLowerCase().startsWith(".agent-team/"))
      return { status: 403, body: { error: "Choose a workspace folder." } };
    const endpoint = resolve(ids[0]);
    if (!endpoint) return { status: 404, body: { error: "Unknown workspace." } };
    return { status: 200, body: await endpoint(q) };
  } catch (e) {
    if (e instanceof LinkLost || e instanceof RelayDenied)
      return { status: e instanceof RelayDenied ? 403 : 502, body: { error: e.message } };
    if (e instanceof SyntaxError) return { status: 400, body: { error: "Invalid JSON." } };
    if (e instanceof DeviceUnavailable) return { status: e.status, body: { error: e.message } };
    if (e instanceof Error && errors.has(e.message))
      return { status: errors.get(e.message)!, body: { error: e.message } };
    return {
      status: 502,
      body: { error: "File transfer failed. Check the path, permissions and device version." },
    };
  }
}
