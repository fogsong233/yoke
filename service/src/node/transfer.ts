import { nodeRtc } from "./rtc";
import { checkName, privateName, sameFile } from "./scoped-folder";
import { FilePeer } from "./file-peer";
import { iceProvider } from "../transport/ice";
import type { IceProvider } from "../transport/signal";
import type { Block } from "../transport/peer";
import { DevicePool, type ChannelLease, type DeviceLink } from "../transport/device-pool";
import { LinkLost } from "../transport/route";
import type { PoolCommand } from "../transport/pool-signal";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { windowsPermissions } from "./platform/windows-permissions";
import {
  TRANSFER_CHUNK,
  TRANSFER_LIMIT,
  transferRequest,
  type TransferEndpoint,
  type TransferReply,
  type TransferRequest,
} from "../protocol/transfer";

const inbox = /^\.agent-team\/inbox\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
async function directory(root: string, dir: string, create: boolean) {
  if (dir === ".") return { folder: root, created: undefined };
  const delivery = inbox.test(dir);
  let folder = root;
  let created: BigIntStats | undefined;
  const names = dir.split("/");
  for (const [index, name] of names.entries()) {
    if (!(delivery && index === 0)) checkName(name);
    folder = path.join(folder, name);
    let made = false;
    if (delivery && create) {
      try {
        await fs.mkdir(folder, { mode: 0o700 });
        made = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const stat = await fs.lstat(folder, { bigint: true });
    if (!stat.isDirectory() || path.relative(folder, await fs.realpath(folder)))
      throw Error("Linked or invalid transfer directory");
    if (made && index === names.length - 1) created = stat;
  }
  return { folder, created };
}

type Transfer = {
  file: fs.FileHandle;
  stat: BigIntStats;
  base: string;
  root: string;
  size: number;
  offset: number;
  hash: Hash;
  target?: { dir: string; name: string; tmp: string; created?: BigIntStats };
  timer?: NodeJS.Timeout;
  pending?: Promise<unknown>;
  cancelled?: boolean;
  peer?: FilePeer;
  rtc?: true;
  owner?: string;
  principal?: string;
  pooled?: boolean;
  binding?: ChannelLease;
  scope?: AbortSignal;
  verify?: () => Promise<void>;
  detach?: () => void;
};
const active = new Map<string, Transfer>();
const pools = new WeakMap<AbortSignal, DevicePool>();
let restrict: ReturnType<typeof windowsPermissions> | undefined;
let starting = 0;

async function removeEmptyInbox(folder: string, created: BigIntStats) {
  try {
    const current = await fs.lstat(folder, { bigint: true });
    if (
      !current.isDirectory() ||
      !sameFile(current, created) ||
      path.relative(folder, await fs.realpath(folder))
    )
      return;
    await fs.rmdir(folder);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}

function unchanged(a: BigIntStats, b: BigIntStats) {
  return (
    sameFile(a, b) &&
    a.size === b.size &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs &&
    a.nlink === 1n
  );
}

async function cleanup(id: string, t: Transfer) {
  if (!active.delete(id)) return;
  clearTimeout(t.timer);
  t.detach?.();
  t.peer?.close();
  await t.file.close();
  if (t.target) {
    const { tmp } = t.target;
    const current = await fs.lstat(tmp, { bigint: true }).catch(() => null);
    if (current && sameFile(current, t.stat)) {
      await fs.unlink(tmp);
      await fs.rmdir(path.dirname(tmp));
      if (t.target.created)
        await removeEmptyInbox(path.dirname(path.dirname(tmp)), t.target.created);
    }
  }
}

function expire(id: string, t: Transfer) {
  t.timer = setTimeout(
    () => void cleanup(id, t).catch(() => console.error("Transfer cleanup failed")),
    120000,
  ).unref();
}

async function start(
  base: string,
  root: string,
  q: Extract<TransferRequest, { op: "open" | "create" }>,
  scope?: AbortSignal,
  owner?: string,
  principal?: string,
  verify?: () => Promise<void>,
): Promise<TransferReply> {
  const id = randomUUID();
  const name = q.op === "create" ? q.name : q.path.split("/").pop()!;
  const dir =
    q.op === "create" ? q.dir : q.path.includes("/") ? q.path.slice(0, -name.length - 1) : ".";
  checkName(name);
  if (scope?.aborted) throw Error("Transfer cancelled");
  const { folder, created } = await directory(root, dir, q.op === "create");
  let t: Transfer;
  try {
    const dest = path.join(folder, name);
    const config = path.join(base, "config.toml");
    if (!path.relative(config, dest)) throw Error("Private device configuration");
    const existing = await fs.lstat(dest, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    const rtc = await nodeRtc().then(
      () => true as const,
      () => undefined,
    );
    const state = { root, base, offset: 0, hash: createHash("sha256"), rtc, owner, principal };
    if (scope?.aborted) throw Error("Transfer cancelled");
    if (q.op === "create") {
      if (existing) throw Error("File already exists");
      const staging = await fs.mkdtemp(path.join(folder, ".transfer-"));
      const tmp = path.join(staging, "data");
      let file: fs.FileHandle | undefined;
      try {
        if (process.platform === "win32") (restrict ??= windowsPermissions())(staging, true);
        file = await fs.open(tmp, "wx", 0o600);
        restrict?.(tmp, false);
        t = {
          ...state,
          size: q.size,
          file,
          stat: await file.stat({ bigint: true }),
          target: { dir, name, tmp, created },
        };
      } catch (e) {
        if (file) {
          await file.close();
          await fs.unlink(tmp);
        }
        await fs.rmdir(staging);
        throw e;
      }
    } else {
      if (
        !existing?.isFile() ||
        existing.nlink !== 1n ||
        path.relative(dest, await fs.realpath(dest))
      )
        throw Error("Expected an unlinked regular file");
      if (existing.size > TRANSFER_LIMIT) throw Error("File exceeds transfer limit");
      const secret = await fs.stat(config, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      if (secret && sameFile(secret, existing)) throw Error("Private device configuration");
      const file = await fs.open(
        dest,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat({ bigint: true });
        if (!sameFile(stat, existing) || stat.size !== existing.size) throw Error("Source changed");
        t = { ...state, file, stat, size: Number(stat.size) };
      } catch (e) {
        await file.close();
        throw e;
      }
    }
  } catch (error) {
    if (created) await removeEmptyInbox(folder, created);
    throw error;
  }
  t.verify = verify;
  active.set(id, t);
  t.scope = scope;
  if (scope) {
    const abort = () => {
      void cancel(id, t).catch(() => console.error("Transfer cleanup failed"));
    };
    scope.addEventListener("abort", abort, { once: true });
    t.detach = () => scope.removeEventListener("abort", abort);
    if (scope.aborted) {
      await cancel(id, t);
      throw Error("Transfer cancelled");
    }
  }
  expire(id, t);
  const { rtc } = t;
  return q.op === "open"
    ? { op: "open", id, size: t.size, ...(rtc && { rtc }) }
    : { op: "create", id, ...(rtc && { rtc }) };
}

async function readBlock(t: Transfer, offset: number) {
  if (t.offset !== offset) throw Error("Unexpected transfer offset");
  const { file, size, hash } = t;
  const bytes = Buffer.alloc(Math.min(size - offset, TRANSFER_CHUNK));
  const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
  const stat = await file.stat({ bigint: true });
  if (t.verify) await t.verify();
  if (bytesRead !== bytes.length || !unchanged(stat, t.stat)) throw Error("Source changed");
  hash.update(bytes);
  t.offset += bytesRead;
  return {
    offset,
    data: bytes,
    ...(t.offset === size && { sha256: hash.digest("hex") }),
  };
}

async function writeBlock(t: Transfer, offset: number, bytes: Uint8Array) {
  if (t.offset !== offset) throw Error("Unexpected transfer offset");
  const { file, size, hash } = t;
  if (!bytes.length || bytes.length > TRANSFER_CHUNK || offset + bytes.length > size)
    throw Error("Invalid transfer chunk");
  if (!unchanged(await file.stat({ bigint: true }), t.stat)) throw Error("Upload changed");
  const { bytesWritten } = await file.write(bytes, 0, bytes.length, offset);
  if (bytesWritten !== bytes.length) throw Error("Incomplete write");
  t.stat = await file.stat({ bigint: true });
  hash.update(bytes);
  t.offset += bytesWritten;
  return { offset, data: new Uint8Array(0) };
}

async function advance(
  t: Transfer,
  q: Extract<TransferRequest, { op: "read" | "write" | "commit" }>,
): Promise<TransferReply> {
  const { file, size, hash, offset, target } = t;
  if (!target && q.op === "read") {
    const { data, sha256 } = await readBlock(t, q.offset);
    return { op: "read", data: data.toString("base64"), ...(sha256 && { sha256 }) };
  }
  if (target && q.op === "write") {
    const bytes = Buffer.from(q.data, "base64");
    if (bytes.toString("base64") !== q.data) throw Error("Invalid transfer chunk");
    await writeBlock(t, q.offset, bytes);
    return { op: "write", offset: t.offset };
  }
  if (target && q.op === "commit") {
    const { dir, name, tmp } = target;
    if (offset !== size) throw Error("Incomplete transfer");
    const sha256 = hash.digest("hex");
    if (q.sha256 && q.sha256 !== sha256) throw Error("Transfer checksum mismatch");
    await file.sync();
    const { folder } = await directory(t.root, dir, false);
    if (!(await fs.lstat(path.dirname(tmp))).isDirectory())
      throw Error("Invalid staging directory");
    const staged = await fs.lstat(tmp, { bigint: true });
    if (!unchanged(staged, t.stat) || staged.size !== BigInt(size) || t.cancelled)
      throw Error("Upload changed or cancelled");
    // link publishes the complete file atomically and fails if a concurrent writer won.
    await fs.link(tmp, path.join(folder, name));
    target.created = undefined;
    return { op: "commit", path: path.posix.join(dir, name), size, sha256 };
  }
  throw Error("Unexpected transfer operation");
}

async function cancel(id: string, t: Transfer) {
  t.cancelled = true;
  t.peer?.close();
  await t.pending?.catch(() => undefined);
  await cleanup(id, t);
}

function bindPeer(id: string, t: Transfer) {
  return (t.peer ??= new FilePeer(!!t.target, async ({ offset, data }: Block) => {
    if (t.pending || t.cancelled || !active.has(id)) throw Error("Transfer busy");
    clearTimeout(t.timer);
    try {
      const work = t.target ? writeBlock(t, offset, data) : readBlock(t, offset);
      t.pending = work;
      const reply = await work;
      if (t.cancelled) throw Error("Transfer cancelled");
      expire(id, t);
      return {
        offset: reply.offset,
        data: reply.data,
        tag: "sha256" in reply ? reply.sha256 : undefined,
      };
    } catch (error) {
      await cleanup(id, t);
      throw error;
    } finally {
      t.pending = undefined;
    }
  }));
}

export function localEndpoint(
  baseDir: string,
  cwd: string,
  scope?: AbortSignal,
  ice: IceProvider = iceProvider({}),
  owner?: string,
  principal?: string,
  pooled = false,
  share?: { scope: AbortSignal; verify: (path: string) => Promise<void>; delivery?: boolean },
  deliveryScope?: AbortSignal,
): TransferEndpoint {
  const base = path.resolve(baseDir);
  const fileScope = share?.scope ?? deliveryScope ?? scope;
  function find(id: string, root: string) {
    const t = active.get(id);
    if (
      t?.base === base &&
      t.root === root &&
      fileScope === t.scope &&
      owner === t.owner &&
      principal === t.principal
    )
      return t;
  }
  const call: TransferEndpoint = async (request) => {
    const q = transferRequest.parse(request);
    if (share && q.op !== "open" && q.op !== "read" && q.op !== "cancel")
      throw Error("Transfer access revoked");
    if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
    const root = await fs.realpath(cwd);
    if (
      root.split(path.sep).some((name) => privateName.test(name)) ||
      (await fs.lstat(cwd)).isSymbolicLink()
    )
      throw Error("Private or linked workspace");
    if (q.op === "create" || q.op === "open") {
      if (starting + active.size >= 64) throw Error("Too many transfers");
      starting++;
      try {
        const verify = share && q.op === "open" ? () => share.verify(q.path) : undefined;
        if (verify) await verify();
        return await start(base, root, q, fileScope, owner, principal, verify);
      } finally {
        starting--;
      }
    }
    const { id } = q;
    const t = find(id, root);
    if (!t) {
      if (q.op === "cancel") return { op: "cancel" };
      throw Error("Unknown or expired transfer");
    }
    if (q.op === "cancel") {
      await cancel(id, t);
      return { op: "cancel" };
    }
    if (t.pending || t.cancelled || (t.peer && q.op !== "commit")) throw Error("Transfer busy");
    clearTimeout(t.timer);
    try {
      const work = advance(t, q);
      t.pending = work;
      const reply = await work;
      if (t.cancelled || reply.op === "commit" || (reply.op === "read" && reply.sha256))
        await cleanup(id, t);
      else expire(id, t);
      return reply;
    } catch (e) {
      await cleanup(id, t);
      throw e;
    } finally {
      t.pending = undefined;
    }
  };
  call.peer = {
    device: scope ?? active,
    ice,
    command: async (q) => {
      if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
      const root = await fs.realpath(cwd);
      const t = find(q.id, root);
      if (!t || t.cancelled || t.pending || t.pooled) throw Error("Unknown or expired transfer");
      if (!t.rtc && q.op !== "local") throw Error("WebRTC unavailable");
      let target: FilePeer | undefined;
      if (share && (q.op === "local" || q.op === "push")) throw Error("Transfer access revoked");
      if (q.op === "local") {
        const dest = active.get(q.target);
        if (
          !dest ||
          dest.base !== base ||
          dest.scope !== scope ||
          (dest.owner !== owner && !principal) ||
          dest.principal !== principal ||
          dest.cancelled ||
          dest.pending ||
          !inbox.test(dest.target?.dir ?? "")
        )
          throw Error("Invalid local delivery");
        target = bindPeer(q.target, dest);
      }
      return bindPeer(q.id, t).command(q, target);
    },
  };
  if (pooled && scope) {
    let pool = pools.get(scope);
    if (!pool) pools.set(scope, (pool = new DevicePool(nodeRtc, scope)));
    const registry = pool;
    async function file(q: Extract<PoolCommand, { transfer: string }>) {
      if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
      const t = find(q.transfer, await fs.realpath(cwd));
      if (!t || t.cancelled || !t.rtc || !principal || (t.peer && !t.pooled))
        throw Error("Unknown or expired transfer");
      return t;
    }
    call.peer.pool = async (namespace, q) => {
      let link: DeviceLink | undefined;
      try {
        if (
          share &&
          (share.delivery ? !namespace.startsWith("device:") : namespace !== "browser:" + principal)
        )
          throw Error("Transfer access revoked");
        if (q.op === "drop") {
          registry.drop(q.link, namespace);
          return { op: "ok" };
        }
        if (q.op === "offer" || q.op === "answer") {
          const link = await registry.create(q.link, namespace, q.route, q.servers);
          try {
            const sdp = await link.peer.describe(q.op === "answer" ? q.sdp : undefined);
            if (q.op === "answer")
              void link.peer.ready().then(
                () => link.connected(),
                () => link.close(),
              );
            return { op: "description", sdp };
          } catch {
            link.close();
            throw new LinkLost();
          }
        }
        link = registry.link(q.link, namespace);
        if (q.op === "accept") {
          await link.peer.accept(q.sdp);
          await link.peer.ready();
          link.connected();
          return { op: "ok" };
        }
        const t = await file(q);
        const browser = namespace.startsWith("browser:");
        if (browser && namespace !== "browser:" + principal) throw Error("Invalid peer grant");
        if (q.op === "bind") {
          if (
            (browser && q.sender) ||
            (!browser && (q.sender ? t.target : !inbox.test(t.target?.dir ?? "")))
          )
            throw Error("Invalid peer delivery");
          t.pooled = true;
          const peer = bindPeer(q.transfer, t);
          const connection = link;
          const grant = connection.bind(
            q.channel,
            t,
            peer.signal,
            q.sender
              ? undefined
              : (request) => {
                  if (!browser) connection.channel(q.channel, t).renew();
                  return peer.exchange(request);
                },
          );
          t.binding?.close();
          t.binding = grant;
          await grant.ready();
          return { op: "ok" };
        }
        const grant = link.channel(q.channel, t);
        grant.renew();
        if (q.op === "keep") return { op: "ok" };
        if (browser || !t.peer) throw Error("Invalid peer delivery");
        return await t.peer.push(q.offset, (offset, data) => grant.send(offset, data));
      } catch (error) {
        if (error instanceof LinkLost) {
          if (link?.peer.available && "transfer" in q) throw Error("WebRTC channel lost");
          return { op: "lost" };
        }
        throw error;
      }
    };
  }
  return call;
}
