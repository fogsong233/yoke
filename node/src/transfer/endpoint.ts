import { resolveInbox } from "../platform/state-storage";
import { legacyState, parseInbox } from "yoke-wire/state-names";
import { PeerFailure, TransferFailure } from "yoke-wire/protocol/failure";
import { configurationFile } from "yoke-wire/runtime-storage";
import { nodeRtc } from "../transport/rtc";
import { devicePeerPool } from "../transport/device-pool";
import { validName, privateName, sameFile } from "../scoped-folder";
import { FilePeer } from "./file-peer";
import * as K from "yoke-wire/kernel/bindings";
import { FileSession } from "yoke-wire/kernel/machines";
import { iceProvider } from "yoke-wire/transport/ice";
import type { IceProvider } from "yoke-wire/transport/signal";
import type { Block } from "yoke-wire/transport/peer";
import type { ChannelLease, DeviceLink } from "yoke-wire/transport/device-pool";
import { LinkLost } from "yoke-wire/transport/route";
import type { PoolCommand } from "yoke-wire/transport/pool-signal";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import type { PrivateFiles } from "../platform/files";
import {
  transferRequest,
  type TransferEndpoint,
  type TransferReply,
  type TransferRequest,
} from "yoke-wire/protocol/transfer";

async function directory(root: string, dir: string, create: boolean) {
  if (dir === ".") return { folder: root, created: undefined };
  const delivery = parseInbox(dir);
  let folder = root;
  let created: BigIntStats | undefined;
  const names = dir.split("/");
  for (const [index, name] of names.entries()) {
    if (!(delivery && index === 0) && !validName(name)) throw new TransferFailure("invalid_name");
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
      throw new TransferFailure("invalid_directory");
    if (made && index === names.length - 1) created = stat;
  }
  return { folder, created };
}

type Transfer = {
  file: fs.FileHandle;
  stat: BigIntStats;
  base: string;
  root: string;
  flow: FileSession;
  recent: { request: Uint8Array; response: Block }[];
  hash: Hash;
  target?: { dir: string; receiptDir: string; name: string; tmp: string; created?: BigIntStats };
  timer?: NodeJS.Timeout;
  pending?: Promise<unknown>;
  peer?: FilePeer;
  rtc?: true;
  owner?: string;
  principal?: string;
  binding?: ChannelLease;
  scope?: AbortSignal;
  verify?: () => Promise<void>;
  detach?: () => void;
};
const active = new Map<string, Transfer>();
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
    () => void cancel(id, t).catch(() => console.error("Transfer cleanup failed")),
    K.FILE_IDLE_MS,
  ).unref();
}

async function start(
  files: PrivateFiles,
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
  const requested =
    q.op === "create" ? q.dir : q.path.includes("/") ? q.path.slice(0, -name.length - 1) : ".";
  if (!validName(name)) throw new TransferFailure("invalid_name");
  if (scope?.aborted) throw Error("Transfer cancelled");
  const inbox = parseInbox(requested);
  let dir: string;
  try {
    dir = resolveInbox(root, requested, q.op === "create");
  } catch {
    throw new TransferFailure("invalid_directory");
  }
  const { folder, created } = await directory(root, dir, q.op === "create");
  let t: Transfer;
  try {
    const dest = path.join(folder, name);
    const config = configurationFile(base, path.join);
    if (!path.relative(config, dest)) throw new TransferFailure("private_configuration");
    const existing = await fs.lstat(dest, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    const rtc = await nodeRtc().then(
      () => true as const,
      () => undefined,
    );
    const flow = new FileSession();
    check(
      flow.step(
        K.FILE_OPEN,
        q.op === "create" ? q.size : Number(existing?.size ?? 0n),
        Number(q.op === "create"),
      ),
    );
    const state = {
      root,
      base,
      flow,
      recent: [],
      hash: createHash("sha256"),
      rtc,
      owner,
      principal,
    };
    if (scope?.aborted) throw Error("Transfer cancelled");
    if (q.op === "create") {
      if (existing) throw new TransferFailure("file_exists");
      const staging = await fs.mkdtemp(path.join(folder, ".transfer-"));
      const tmp = path.join(staging, "data");
      let file: fs.FileHandle | undefined;
      try {
        if (process.platform === "win32") files.restrictDirectory(staging);
        file = await fs.open(tmp, "wx", 0o600);
        if (process.platform === "win32") files.makePrivate(tmp);
        t = {
          ...state,
          file,
          stat: await file.stat({ bigint: true }),
          target: {
            dir,
            receiptDir: inbox?.name === legacyState ? requested : dir,
            name,
            tmp,
            created,
          },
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
        throw new TransferFailure("not_regular");
      const secret = await fs.stat(config, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      if (secret && sameFile(secret, existing)) throw new TransferFailure("private_configuration");
      const file = await fs.open(
        dest,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat({ bigint: true });
        if (!sameFile(stat, existing) || stat.size !== existing.size)
          throw new TransferFailure("source_changed");
        t = { ...state, file, stat };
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
    ? { op: "open", id, size: t.flow.size, ...(rtc && { rtc }) }
    : { op: "create", id, ...(rtc && { rtc }) };
}

function check(action: number) {
  switch (action) {
    case K.FILE_LIMIT:
      throw new TransferFailure("too_large");
    case K.FILE_BUSY:
      throw new TransferFailure("busy");
    case K.FILE_OPERATION:
      throw Error("Unexpected transfer operation");
    case K.FILE_CHUNK:
      throw new TransferFailure("invalid_chunk");
    case K.FILE_MISMATCH:
      throw Error("Transfer retry mismatch");
    case K.FILE_OFFSET:
      throw new TransferFailure("invalid_offset");
    case K.FILE_INCOMPLETE:
      throw new TransferFailure("incomplete");
    case K.FILE_BAD_CHECKSUM:
      throw new TransferFailure("checksum");
    case K.FILE_LOST:
      throw new LinkLost();
    case K.FILE_FAILED:
    case K.FILE_CANCELLED:
      throw Error("Transfer cancelled");
    case K.FILE_READY:
    case K.FILE_DIGEST:
    case K.FILE_PUBLISH:
      return action;
    default:
      throw Error("Unexpected transfer operation");
  }
}

// Keep the descriptor alive until native I/O settles. Rust decides whether a
// rejected request can be retried or must tear down the whole session.
async function perform<T>(id: string, t: Transfer, action: number, io: () => Promise<T>) {
  const { flow } = t;
  if (
    action < 0 ||
    action === K.FILE_CANCELLED ||
    action === K.FILE_FAILED ||
    action === K.FILE_DONE
  ) {
    if (flow.phase === K.FILE_FAILED) await cleanup(id, t);
    check(action);
    throw new TransferFailure("expired");
  }
  clearTimeout(t.timer);
  const work = io();
  t.pending = work;
  try {
    return await work;
  } catch (error) {
    if (flow.phase !== K.FILE_READY) flow.step(K.FILE_FAIL);
    throw error;
  } finally {
    t.pending = undefined;
    if (flow.phase === K.FILE_READY) expire(id, t);
    else await cleanup(id, t);
  }
}

function exchange(
  id: string,
  t: Transfer,
  { offset, data }: Block,
  mode: number,
  writing = -1,
  length = data.length,
) {
  const { flow, file, hash } = t;
  const action = flow.step(K.FILE_BLOCK, offset, length, mode, writing);
  return perform(id, t, action, async () => {
    if (action === K.FILE_REPLAY) {
      const previous = t.recent[flow.slot];
      if (t.verify) await t.verify();
      if (!unchanged(await file.stat({ bigint: true }), t.stat))
        throw new TransferFailure("source_changed");
      check(flow.step(K.FILE_MATCH, Number(Buffer.compare(data, previous.request) === 0)));
      return { block: previous.response, end: flow.end };
    }

    let response: Block;
    if (action === K.FILE_READ) {
      const bytes = Buffer.alloc(flow.count);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
      const stat = await file.stat({ bigint: true });
      if (t.verify) await t.verify();
      if (!unchanged(stat, t.stat)) throw new TransferFailure("source_changed");
      const result = check(flow.step(K.FILE_COMPLETE, bytesRead));
      hash.update(bytes);
      response = {
        offset,
        data: bytes,
        tag: result === K.FILE_DIGEST ? hash.digest("hex") : undefined,
      };
    } else {
      if (action !== K.FILE_WRITE) throw Error("Unexpected transfer operation");
      if (!unchanged(await file.stat({ bigint: true }), t.stat)) throw Error("Upload changed");
      const { bytesWritten } = await file.write(data, 0, data.length, offset);
      t.stat = await file.stat({ bigint: true });
      check(flow.step(K.FILE_COMPLETE, bytesWritten));
      hash.update(data);
      response = { offset, data: new Uint8Array(0) };
    }
    if (flow.slot >= 0) t.recent[flow.slot] = { request: data, response };
    return { block: response, end: flow.end };
  });
}

function commit(id: string, t: Transfer, expected?: string): Promise<TransferReply> {
  const { file, flow, target } = t;
  return perform<TransferReply>(id, t, flow.step(K.FILE_COMMIT), async () => {
    const { dir, receiptDir, name, tmp } = target!;
    const sha256 = t.hash.digest("hex");
    await file.sync();
    const { folder } = await directory(t.root, dir, false);
    if (!(await fs.lstat(path.dirname(tmp))).isDirectory())
      throw Error("Invalid staging directory");
    const staged = await fs.lstat(tmp, { bigint: true });
    if (!unchanged(staged, t.stat) || staged.size !== BigInt(flow.size))
      throw Error("Upload changed or cancelled");
    check(flow.step(K.FILE_CHECKSUM, Number(expected === undefined || expected === sha256)));
    // link publishes the complete file atomically and fails if a concurrent writer won.
    await fs.link(tmp, path.join(folder, name));
    flow.step(K.FILE_PUBLISHED);
    target!.created = undefined;
    return { op: "commit", path: path.posix.join(receiptDir, name), size: flow.size, sha256 };
  });
}

async function cancel(id: string, t: Transfer) {
  t.flow.step(K.FILE_CANCEL);
  t.peer?.close();
  await t.pending?.catch(() => undefined);
  await cleanup(id, t);
}

function bindPeer(id: string, t: Transfer, mode: number) {
  if (t.flow.step(K.FILE_ATTACH, mode) !== K.FILE_READY) throw new TransferFailure("expired");
  return (t.peer ??= new FilePeer(
    t.flow,
    async (request) => (await exchange(id, t, request, K.FILE_PEER)).block,
  ));
}

async function transferBlock(
  id: string,
  t: Transfer,
  q: Extract<TransferRequest, { op: "read" | "write" }>,
): Promise<TransferReply> {
  const writing = Number(q.op === "write");
  if (q.resume) {
    check(t.flow.step(K.FILE_ATTACH, K.FILE_RELAY, writing));
    t.binding?.close();
    t.peer?.stopRtc();
    await t.pending;
  }
  const data = q.op === "write" ? Buffer.from(q.data, "base64") : Buffer.alloc(0);
  const length = q.op === "write" && data.toString("base64") !== q.data ? -1 : data.length;
  const { block, end } = await exchange(
    id,
    t,
    { offset: q.offset, data },
    q.resume ? K.FILE_RELAY : K.FILE_DIRECT,
    writing,
    length,
  );
  return q.op === "write"
    ? { op: "write", offset: end }
    : {
        op: "read",
        data: Buffer.from(block.data).toString("base64"),
        ...(block.tag && { sha256: block.tag }),
      };
}

function localEndpoint(
  files: PrivateFiles,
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
      throw new PeerFailure("denied", "Transfer access revoked");
    if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
    const root = await fs.realpath(cwd);
    if (root.split(path.sep).some(privateName) || (await fs.lstat(cwd)).isSymbolicLink())
      throw new TransferFailure("private_workspace");
    if (q.op === "create" || q.op === "open") {
      if (starting + active.size >= K.FILE_MAX_ACTIVE) throw new TransferFailure("too_many");
      starting++;
      try {
        const verify = share && q.op === "open" ? () => share.verify(q.path) : undefined;
        if (verify) await verify();
        return await start(files, base, root, q, fileScope, owner, principal, verify);
      } finally {
        starting--;
      }
    }
    const { id } = q;
    const t = find(id, root);
    if (!t) {
      if (q.op === "cancel") return { op: "cancel" };
      throw new TransferFailure("expired");
    }
    if (q.op === "cancel") {
      await cancel(id, t);
      return { op: "cancel" };
    }
    return q.op === "commit" ? commit(id, t, q.sha256) : transferBlock(id, t, q);
  };
  call.peer = {
    device: scope ?? active,
    transferWindow: K.maxWindow,
    ice,
    command: async (q) => {
      if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
      const root = await fs.realpath(cwd);
      const t = find(q.id, root);
      if (!t) throw new TransferFailure("expired");
      if (!t.rtc && q.op !== "local") throw Error("WebRTC unavailable");
      let target: FilePeer | undefined;
      if (share && (q.op === "local" || q.op === "push"))
        throw new PeerFailure("denied", "Transfer access revoked");
      if (q.op === "local") {
        const dest = active.get(q.target);
        if (
          !dest ||
          dest.base !== base ||
          dest.scope !== scope ||
          (dest.owner !== owner && !principal) ||
          dest.principal !== principal ||
          !parseInbox(dest.target?.dir ?? "")
        )
          throw Error("Invalid local delivery");
        target = bindPeer(q.target, dest, K.FILE_PEER);
      }
      return bindPeer(q.id, t, K.FILE_PEER).command(q, target);
    },
  };
  if (pooled && scope) {
    const registry = devicePeerPool(scope);
    async function file(q: Extract<PoolCommand, { transfer: string }>) {
      if (!path.isAbsolute(cwd)) throw Error("Expected absolute workspace path");
      const t = find(q.transfer, await fs.realpath(cwd));
      if (!t || !t.rtc || !principal || (q.op !== "bind" && t.flow.mode !== K.FILE_POOL))
        throw new TransferFailure("expired");
      return t;
    }
    call.peer.pool = async (namespace, q) => {
      let link: DeviceLink | undefined;
      try {
        if (
          share &&
          (share.delivery
            ? namespace.kind !== "device"
            : namespace.kind !== "browser" || namespace.id !== principal)
        )
          throw new PeerFailure("denied", "Transfer access revoked");
        if (!("transfer" in q)) return await registry.negotiate(namespace, q);
        link = registry.link(q.link, namespace);
        const t = await file(q);
        const browser = namespace.kind === "browser";
        if (browser && namespace.id !== principal) throw Error("Invalid peer grant");
        if (q.op === "bind") {
          if (
            (browser && q.sender) ||
            (!browser && (q.sender ? t.target : !parseInbox(t.target?.dir ?? "")))
          )
            throw Error("Invalid peer delivery");
          const peer = bindPeer(q.transfer, t, K.FILE_POOL);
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
        if (q.count && q.count > 1)
          return await t.peer.pushWindow(q.offset, q.count, (blocks) => grant.sendWindow(blocks));
        return await t.peer.push(q.offset, (offset, data) => grant.send(offset, data));
      } catch (error) {
        if (error instanceof LinkLost) {
          if (link?.peer.available && "transfer" in q) return { op: "lost", scope: "channel" };
          return { op: "lost" };
        }
        throw error;
      }
    };
  }
  return call;
}

export function createFileEndpoint(files: PrivateFiles) {
  return localEndpoint.bind(undefined, files);
}

export type LocalEndpoint = ReturnType<typeof createFileEndpoint>;
