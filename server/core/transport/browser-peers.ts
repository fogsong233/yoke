import { PeerFailure, TransferFailure } from "yoke-wire/protocol/failure";
import {
  browserPrincipal,
  scoped,
  assertBrowserAccess,
  type BrowserAccess,
  type BrowserSession,
} from "./browser-access";
import type { ShareDevice } from "../transfer/files";
import { sameOwner, type BrowserOwner } from "yoke-wire/transport/peer-owner";
import type { RtcEndpoint, TransferEndpoint } from "yoke-wire/protocol/transfer";
import {
  peerRequest,
  surfacePeerLifetime,
  type PoolLinkCommand,
  type PeerReply,
  type PeerRequest,
} from "yoke-wire/transport/pool-signal";
import { directIdle, peerTimer, relayIdle, setupTime } from "yoke-wire/transport/pool";
import { validMediaSdp, validSdp } from "yoke-wire/transport/peer-reply";
import { LinkLost } from "yoke-wire/transport/route";
import type { Route } from "yoke-wire/transport/route";
import { peerLoss } from "yoke-wire/transport/signal";
import { transferError, transferTarget, shareTarget } from "../transfer/http";
import {
  sameTarget,
  sharedRead,
  type FileTarget,
  type ShareTarget,
} from "yoke-wire/protocol/shares";
import { RAW_LIMIT } from "yoke-wire/protocol/files";
import type { SurfacePeerRef, SurfaceRouteTier, SurfaceTarget } from "yoke-wire/protocol/surface";

export type TransferPlace = {
  cwd: string;
  hostId: string;
  archivedAt?: number | null;
  endpoint: TransferEndpoint;
  downloadAt?: (root: string) => TransferEndpoint;
};
type Resolve = (ws: string, access: BrowserAccess) => TransferPlace | undefined;
type FileGrant = {
  id: string;
  ws: FileTarget;
  place: TransferPlace;
  access: BrowserAccess;
  until: number;
  bound?: { link: Connection; channel: string };
};
type Connection = {
  id: string;
  owner: BrowserOwner;
  hostId: string;
  device: RtcEndpoint["device"];
  pool: SurfacePeerEndpoint["pool"];
  access: BrowserAccess;
  route: Route;
  media?: "av" | "video";
  surfaceId?: string;
  channels: Map<string, FileGrant>;
  streams: Set<string>;
  surfaceOnly: boolean;
  timer?: ReturnType<typeof peerTimer>;
  phase: "offer" | "accept" | "connecting" | "ready";
};
export type SurfacePeerEndpoint = Pick<RtcEndpoint, "device" | "ice"> & {
  media?: true;
  pool: (
    owner: BrowserOwner,
    command: PoolLinkCommand,
  ) => ReturnType<NonNullable<RtcEndpoint["pool"]>>;
};

function ownerOf(access: BrowserAccess, host: string): BrowserOwner {
  const id = browserPrincipal(access, host);
  if (!id) throw new LinkLost();
  return { kind: "browser", id };
}

const fileIdle = 120_000;
// Legacy RTC sends no keepalives to the center. The device expires idle files per block.
const legacyGrantLifetime = 24 * 60 * 60_000;

export function peerResourcesChanged(message: unknown) {
  if (!message || typeof message !== "object" || !("type" in message)) return false;
  return (
    message.type === "workspace_deleted" ||
    message.type === "workspace_archived" ||
    message.type === "workspace_updated" ||
    message.type === "hosts_update"
  );
}

function sameDevice(one: TransferPlace, other: TransferPlace) {
  return one.hostId === other.hostId && one.endpoint.peer?.device === other.endpoint.peer?.device;
}

function downloadPath(cwd: string, path: string) {
  const windows = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd);
  const root = (windows ? /^[a-z]:\//i : /^\/(?!\/)/).exec(path)?.[0];
  if (root) return { root, relative: path.slice(root.length) };
  if (windows && path.startsWith("//")) {
    const share = /^\/\/[^/]+\/[^/]+\//.exec(cwd.replaceAll("\\", "/") + "/")?.[0];
    if (share && path.toLowerCase().startsWith(share.toLowerCase()))
      return { root: share, relative: path.slice(share.length) };
  }
  if (/^(?:[a-z]:|[\\/])/i.test(path)) throw new TransferFailure("invalid_name");
}

export class BrowserPeers {
  private readonly files = new Map<string, FileGrant>();
  private readonly connections = new Map<string, Connection>();
  private sweep?: ReturnType<typeof peerTimer>;

  constructor(
    private readonly workspace: Resolve,
    private readonly online: (hostId: string) => boolean = () => true,
    private readonly shared?: (target: ShareTarget) => ShareDevice | undefined,
    private readonly surface?: (hostId: string) => SurfacePeerEndpoint | undefined,
  ) {}

  private resolve(target: FileTarget, access: BrowserAccess): TransferPlace | undefined {
    if (typeof target === "string") return this.workspace(target, access);
    if (!access.page) throw new PeerFailure("denied", "Transfer access revoked");
    const device = this.shared?.(target);
    if (!device) throw new PeerFailure("denied", "Transfer access revoked");
    const { share, version, revision } = target;
    const endpoint = device.endpoint(
      { share, version, ...(revision && { revision }) },
      browserPrincipal(access, target.device)!,
    );
    return { cwd: version, hostId: target.device, endpoint };
  }

  async preview(url: URL, session: BrowserSession) {
    const target = shareTarget(url, true);
    const raw = url.pathname === "/api/file/raw";
    if (!target || (!raw && url.pathname !== "/api/file"))
      return { status: 400, body: { error: "Select one shared folder." } };
    const input = sharedRead.safeParse({
      ref: {
        share: target.share,
        version: target.version,
        ...(target.revision && { revision: target.revision }),
      },
      raw,
      path: url.searchParams.get("path"),
    });
    if (!input.success) return { status: 400, body: { error: "Invalid relative path." } };
    try {
      const device = this.shared?.(target);
      if (!device || !session.allowed()) throw new PeerFailure("denied", "Transfer access revoked");
      const body = await device.read(input.data);
      if (!session.allowed() || !this.shared?.(target))
        throw new PeerFailure("denied", "Transfer access revoked");
      if (raw) {
        if (!body || typeof body !== "object" || !("raw" in body) || typeof body.raw !== "string")
          throw new PeerFailure("denied", "Transfer access revoked");
        if (Buffer.byteLength(body.raw, "base64") >= RAW_LIMIT)
          throw new TransferFailure("raw_too_large");
        return { status: 200, bytes: Buffer.from(body.raw, "base64"), name: input.data.path };
      }
      return { status: 200, body };
    } catch (e) {
      if (e instanceof TransferFailure && e.code === "raw_too_large") return transferError(e);
      if (target.revision)
        return transferError(
          new TransferFailure(
            "stale_search",
            "File changed or unavailable. Search again before opening.",
          ),
        );
      return transferError(new PeerFailure("denied", "Shared file unavailable or access revoked."));
    }
  }

  filesAt(ws: FileTarget, access: BrowserAccess): TransferEndpoint | undefined {
    assertBrowserAccess(access);
    const place = this.resolve(ws, access);
    if (!place) return;
    const endpoint = place.endpoint;
    const guard = (id: string) => {
      assertBrowserAccess(access);
      const file = this.files.get(id);
      if (file && this.matches(file, ws, place, access)) return file;
      if (file || scoped(access)) throw new TransferFailure("expired");
    };
    const call: TransferEndpoint = async (q) => {
      if (typeof ws !== "string" && q.op !== "open" && q.op !== "read" && q.op !== "cancel")
        throw new PeerFailure("denied", "Transfer access revoked");
      if (q.op === "cancel") {
        assertBrowserAccess(access);
        const existing = this.files.get(q.id);
        if (existing ? !this.matches(existing, ws, place, access) : scoped(access))
          return { op: "cancel" };
      }
      const file = "id" in q ? guard(q.id) : undefined;
      let target = file?.place ?? place;
      if (q.op === "open") {
        const absolute = downloadPath(place.cwd, q.path);
        if (absolute) {
          if (!access.page || place.archivedAt || !place.downloadAt)
            throw new PeerFailure("denied", "Transfer access revoked");
          // Only this read handle uses the volume root. Authorization stays with the original workspace.
          target = { ...place, endpoint: place.downloadAt(absolute.root) };
          q = { op: "open", path: absolute.relative };
        }
      }
      const reply = await target.endpoint(q);
      if (reply.op === "open" || reply.op === "create") {
        if (scoped(access)) {
          const granted = { id: reply.id, ws, place: target, access, until: Date.now() + fileIdle };
          if (!this.valid(granted)) {
            await this.cancel(granted);
            throw new PeerFailure("denied", "Transfer access revoked");
          }
          this.files.set(reply.id, granted);
          this.schedule();
        }
      } else if (file) {
        if (
          reply.op === "cancel" ||
          reply.op === "commit" ||
          (reply.op === "read" && reply.sha256 && !(q.op === "read" && q.resume))
        )
          this.forget(file);
        else file.until = Date.now() + fileIdle;
        assertBrowserAccess(access);
      }
      return reply;
    };
    if (endpoint.peer) {
      const original = endpoint.peer;
      call.peer = {
        ...original,
        command: async (q) => {
          const file = guard(q.id);
          const reply = await (file?.place.endpoint.peer ?? original).command(q);
          if (file && q.op === "accept" && reply.op === "ok")
            file.until = Date.now() + legacyGrantLifetime;
          return reply;
        },
      };
    }
    return call;
  }

  private matches(file: FileGrant, ws: FileTarget, place: TransferPlace, access: BrowserAccess) {
    return (
      sameTarget(file.ws, ws) &&
      file.access.session.id === access.session.id &&
      file.access.page === access.page &&
      place.cwd === file.place.cwd &&
      sameDevice(place, file.place)
    );
  }

  private valid(file: FileGrant) {
    if (!file.access.session.allowed() || file.until <= Date.now()) return false;
    try {
      const current = this.resolve(file.ws, file.access);
      return (
        !!current &&
        this.matches(file, file.ws, current, file.access) &&
        (!current.archivedAt || !!file.place.archivedAt)
      );
    } catch {
      return false;
    }
  }

  private forget(file: FileGrant) {
    if (this.files.get(file.id) === file) this.files.delete(file.id);
    if (file.bound) {
      const { link, channel } = file.bound;
      file.bound = undefined;
      link.channels.delete(channel);
      this.idle(link);
    }
    if (!this.files.size && !this.connections.size) {
      clearTimeout(this.sweep);
      this.sweep = undefined;
    }
  }

  private async cancel(file: FileGrant) {
    this.forget(file);
    await file.place.endpoint({ op: "cancel", id: file.id }).catch(() => undefined);
  }

  private schedule() {
    if (this.sweep || (!this.files.size && !this.connections.size)) return;
    this.sweep = peerTimer(() => {
      this.sweep = undefined;
      this.revalidate();
      this.schedule();
    }, 2000);
  }

  revalidate() {
    for (const file of this.files.values()) if (!this.valid(file)) void this.cancel(file);
    for (const link of this.connections.values())
      if (!link.access.session.allowed() || !this.online(link.hostId)) void this.drop(link);
  }

  async revoke(session: string) {
    await Promise.allSettled([
      ...[...this.files.values()]
        .filter((file) => file.access.session.id === session)
        .map((file) => this.cancel(file)),
      ...[...this.connections.values()]
        .filter((link) => link.access.session.id === session)
        .map((link) => this.drop(link)),
    ]);
  }

  close() {
    for (const file of this.files.values()) void this.cancel(file);
    for (const link of this.connections.values()) void this.drop(link);
  }

  private async drop(link: Connection) {
    if (this.connections.get(link.id) !== link) return;
    this.connections.delete(link.id);
    clearTimeout(link.timer);
    for (const file of link.channels.values())
      if (file.bound?.link === link) file.bound = undefined;
    link.channels.clear();
    link.streams.clear();
    await link.pool(link.owner, { op: "drop", link: link.id }).catch(() => undefined);
  }

  private idle(link: Connection) {
    clearTimeout(link.timer);
    if (this.connections.get(link.id) !== link || link.channels.size || link.streams.size) return;
    const idle =
      link.phase === "ready"
        ? link.route === "direct" && !link.surfaceOnly
          ? directIdle
          : relayIdle
        : setupTime;
    link.timer = peerTimer(() => void this.drop(link), idle);
  }

  private async command(link: Connection, q: PoolLinkCommand) {
    assertBrowserAccess(link.access);
    if (this.connections.get(link.id) !== link) throw new LinkLost();
    const reply = await link.pool(link.owner, q);
    assertBrowserAccess(link.access);
    if (this.connections.get(link.id) !== link) throw new LinkLost();
    if (reply.op === "lost") throw peerLoss(reply);
    return reply;
  }

  async handle(url: URL, raw: Buffer, access: BrowserAccess, lifetime?: unknown) {
    const ws = transferTarget(url);
    const host = url.searchParams.get("surfaceHost");
    if (!ws && (!host || [...url.searchParams].length !== 1))
      return { status: 400, body: { error: "Select one workspace or surface device." } };
    if (!access.page) return { status: 400, body: { error: "Peer page identifier required." } };
    try {
      const parsed = peerRequest.safeParse(JSON.parse(raw.toString("utf8")));
      if (!parsed.success) return { status: 400, body: { error: "Invalid peer request." } };
      if (
        ws &&
        parsed.data.op === "offer" &&
        (parsed.data.media !== undefined || parsed.data.surfaceId !== undefined)
      )
        return { status: 400, body: { error: "Invalid peer request." } };
      const body: PeerReply = ws
        ? await this.signal(ws, access, parsed.data)
        : await this.signalSurface(
            host!,
            access,
            parsed.data,
            surfacePeerLifetime.safeParse(lifetime).success,
          );
      return { status: 200, body };
    } catch (error) {
      return transferError(error);
    }
  }

  bindSurface(
    access: BrowserAccess,
    target: SurfaceTarget,
    ref: SurfacePeerRef,
    tier: Exclude<SurfaceRouteTier, "server">,
  ) {
    assertBrowserAccess(access);
    const link = this.connections.get(ref.link);
    const owner = ownerOf(access, target.hostId);
    const peer = this.surface?.(target.hostId);
    if (
      !peer ||
      !link ||
      !sameOwner(link.owner, owner) ||
      link.hostId !== target.hostId ||
      link.device !== peer.device ||
      link.phase !== "ready" ||
      link.route !== tier ||
      (link.surfaceId !== undefined && link.surfaceId !== target.surfaceId) ||
      link.streams.has(ref.channel) ||
      link.streams.size >= 64
    )
      throw new LinkLost();
    link.streams.add(ref.channel);
    this.idle(link);
    return {
      binding: { owner, link: ref.link, channel: ref.channel },
      close: () => {
        link.streams.delete(ref.channel);
        this.idle(link);
      },
    };
  }

  private async signalSurface(
    host: string,
    access: BrowserAccess,
    q: PeerRequest,
    dedicated: boolean,
  ): Promise<PeerReply> {
    assertBrowserAccess(access);
    if (q.op === "bind" || q.op === "keep") throw Error("Invalid surface peer request");
    const peer = this.surface?.(host);
    const owner = ownerOf(access, host);
    if (q.op === "close") {
      const link = this.connections.get(q.link);
      if (link && sameOwner(link.owner, owner) && link.hostId === host) await this.drop(link);
      return { op: "ok" };
    }
    if (!peer) {
      if (q.op === "offer") return { op: "unsupported" };
      throw new LinkLost();
    }
    return this.negotiate(
      host,
      peer,
      access,
      q,
      () => this.surface?.(host)?.device === peer.device,
      dedicated,
    );
  }

  private findLink(id: string, host: string, device: RtcEndpoint["device"], access: BrowserAccess) {
    const link = this.connections.get(id);
    if (
      !link ||
      !sameOwner(link.owner, ownerOf(access, host)) ||
      link.hostId !== host ||
      link.device !== device
    )
      throw new LinkLost();
    return link;
  }

  private async negotiate(
    host: string,
    peer: SurfacePeerEndpoint,
    access: BrowserAccess,
    q: Extract<PeerRequest, { op: "offer" | "accept" }>,
    valid: () => boolean,
    surfaceOnly = false,
  ): Promise<PeerReply> {
    if (q.op === "offer") {
      const owner = ownerOf(access, host);
      if (this.connections.has(q.link))
        throw new PeerFailure("link_exists", "Peer connection already exists");
      if (
        this.connections.size >= 128 ||
        [...this.connections.values()].filter((v) => sameOwner(v.owner, owner)).length >= 12
      )
        throw new PeerFailure("capacity", "Too many peer connections");
      const link: Connection = {
        id: q.link,
        owner,
        access,
        hostId: host,
        device: peer.device,
        pool: peer.pool,
        route: q.route,
        media: peer.media ? q.media : undefined,
        surfaceId: peer.media && q.media ? q.surfaceId : undefined,
        channels: new Map(),
        streams: new Set(),
        surfaceOnly,
        phase: "offer",
      };
      this.connections.set(link.id, link);
      this.schedule();
      this.idle(link);
      try {
        const servers = await peer.ice(q.route);
        if (!valid()) throw new PeerFailure("denied", "Peer access revoked");
        const command: PoolLinkCommand = {
          op: "offer",
          link: q.link,
          route: q.route,
          servers,
          ...(peer.media && q.media !== undefined ? { media: q.media } : {}),
          ...(peer.media && q.surfaceId !== undefined ? { surfaceId: q.surfaceId } : {}),
        };
        const reply = await this.command(link, command);
        if (reply.op !== "description" || (link.media && !validMediaSdp(reply.sdp)))
          throw new LinkLost();
        link.phase = "accept";
        this.idle(link);
        return { op: "description", sdp: reply.sdp, servers };
      } catch (error) {
        await this.drop(link);
        throw error;
      }
    }
    const link = this.findLink(q.link, host, peer.device, access);
    if (link.phase !== "accept") throw new LinkLost();
    if (!(link.media ? validMediaSdp(q.sdp) : validSdp(q.sdp))) throw new LinkLost();
    link.phase = "connecting";
    try {
      if ((await this.command(link, q)).op !== "ok") throw new LinkLost();
      if (!valid()) throw new PeerFailure("denied", "Peer access revoked");
      link.phase = "ready";
      this.idle(link);
      return { op: "ok" };
    } catch (error) {
      await this.drop(link);
      throw error;
    }
  }

  private async signal(ws: FileTarget, access: BrowserAccess, q: PeerRequest): Promise<PeerReply> {
    assertBrowserAccess(access);
    const place = this.resolve(ws, access);
    if (!place) throw new TransferFailure("workspace_missing");
    const peer = place.endpoint.peer;
    if (q.op === "offer" || q.op === "accept") {
      if (!peer?.pool || place.archivedAt) {
        if (q.op === "offer") return { op: "unsupported" };
        throw new LinkLost();
      }
      return this.negotiate(place.hostId, { ...peer, pool: peer.pool }, access, q, () => {
        const current = this.resolve(ws, access);
        return (
          !!current &&
          !current.archivedAt &&
          place.cwd === current.cwd &&
          sameDevice(place, current)
        );
      });
    }
    if (!peer) throw new LinkLost();
    const link = this.findLink(q.link, place.hostId, peer.device, access);
    if (q.op === "close") {
      await this.drop(link);
      return { op: "ok" };
    }
    if (place.archivedAt) throw new PeerFailure("denied", "Transfer access revoked");
    if (link.phase !== "ready") throw new LinkLost();
    const file = q.op === "bind" ? this.files.get(q.transfer) : link.channels.get(q.channel);
    if (!file || !this.matches(file, ws, place, access) || !this.valid(file))
      throw new TransferFailure("expired");
    const current = file.place.endpoint.peer?.pool;
    if (!current) throw new LinkLost();
    const result = await current(link.owner, { ...q, transfer: file.id });
    if (result.op === "lost") throw peerLoss(result);
    if (result.op !== "ok") throw new LinkLost();
    if (
      this.files.get(file.id) !== file ||
      !this.valid(file) ||
      this.connections.get(link.id) !== link
    )
      throw new PeerFailure("denied", "Transfer access revoked");
    if (q.op === "bind") {
      if (file.bound) {
        file.bound.link.channels.delete(file.bound.channel);
        this.idle(file.bound.link);
      }
      file.bound = { link, channel: q.channel };
      link.channels.set(q.channel, file);
      this.idle(link);
    }
    file.until = Date.now() + fileIdle;
    return { op: "ok" };
  }
}
