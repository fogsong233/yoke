import { randomBytes, createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi, afterEach } from "vitest";
import { AdaptivePath, LinkLost, PeerFailure, type Route } from "yoke-wire/transport/route";
import * as rtc from "../../src/transport/rtc";
import { Peer } from "yoke-wire/transport/peer";
import { localEndpoint } from "../../../scripts/device-runtime";
import { copyFile } from "../../../server/core/transfer/copy";
import { iceProvider } from "yoke-wire/transport/ice";
import { handleTransfer } from "../../../server/core/transfer/http";
import { TRANSFER_CHUNK } from "yoke-wire/protocol/transfer";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function link(
  direct = { rtt: 350, bytesPerSecond: 1500000 },
  relay = { rtt: 100, bytesPerSecond: 1500000 },
) {
  let now = 0;
  const paths: Route[] = [];
  const terminated: Route[] = [];
  const open = vi.fn((route: Route) =>
    Promise.resolve({
      route,
      probe: () => Promise.resolve(route === "direct" ? direct : relay),
      close: () => terminated.push(route),
    }),
  );
  const pipe = new AdaptivePath(
    open,
    (route) => paths.push(route),
    () => now,
  );
  const run = (duration: number) =>
    pipe.run(TRANSFER_CHUNK, (p) => {
      now += duration;
      return Promise.resolve(p.route);
    });
  return { pipe, open, run, paths, terminated };
}

it("stays direct across transient spikes and changes route between acknowledged blocks", async () => {
  const { pipe, run, paths, terminated } = link();
  for (const n of [350, 350, 20, 350, 350, 350]) expect(await run(n)).toBe("direct");
  expect(paths).toEqual(["direct"]);
  expect(await run(300)).toBe("relay");
  expect(terminated).toEqual(["direct"]);
  pipe.close();
  expect(terminated).toEqual(["direct", "relay"]);
});

it("switches on sustained low bandwidth but leaves a slower relay unused", async () => {
  for (const faster of [false, true]) {
    const { run, open, terminated } = link(
      { rtt: 60, bytesPerSecond: 131072 },
      { rtt: 50, bytesPerSecond: faster ? 655360 : 65536 },
    );
    for (let i = 0; i < 3; i++) await run(2000);
    for (let i = 0; i < 6; i++) expect(await run(1000)).toBe(faster ? "relay" : "direct");
    expect(open).toHaveBeenCalledTimes(2);
    expect(terminated).toEqual([faster ? "direct" : "relay"]);
  }
});

it("retries once on connection failure, never on application errors or after cancellation", async () => {
  const a = link();
  a.open.mockRejectedValueOnce(new LinkLost());
  expect(await a.run(100)).toBe("relay");
  const b = link();
  const send = vi.fn(({ route }: { route: Route }) => {
    if (route === "direct") return Promise.reject(new LinkLost());
    return Promise.resolve("ok");
  });
  expect(await b.pipe.run(100, send)).toBe("ok");
  expect(send).toHaveBeenCalledTimes(2);
  const c = link();
  await expect(c.pipe.run(100, () => Promise.reject(Error("revoked")))).rejects.toThrow("revoked");
  expect(c.paths).toEqual(["direct"]);
  await expect(
    c.pipe.run(100, () => {
      c.pipe.close();
      return Promise.reject(new LinkLost());
    }),
  ).rejects.toThrow();
  expect(c.open).toHaveBeenCalledTimes(1);
});

it("keeps working direct paths when relays cannot be reached", async () => {
  const { run, open } = link();
  for (let i = 0; i < 3; i++) await run(350);
  open.mockRejectedValueOnce(Error("no TURN"));
  expect(await run(100)).toBe("direct");
});

it("issues temporary TURN credentials only on demand, without exposing issuers", async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(
      Response.json({
        iceServers: [
          { urls: ["stun:example"] },
          {
            urls: ["turn:example:53", "turns:example:443?transport=tcp"],
            username: "session",
            credential: "ephemeral",
          },
        ],
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const ice = iceProvider({ TURN_KEY_ID: "id", TURN_KEY_API_TOKEN: "private" });
  expect(await ice("direct")).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
  expect(fetch).not.toHaveBeenCalled();
  expect(await ice("relay")).toEqual([
    { urls: ["turns:example:443?transport=tcp"], username: "session", credential: "ephemeral" },
  ]);
  expect(fetch).toHaveBeenCalledOnce();
  fetch.mockRejectedValueOnce(new TypeError("TURN endpoint unreachable"));
  await expect(ice("relay")).rejects.toMatchObject({ code: "relay_unavailable" });
  fetch.mockResolvedValueOnce(new Response("", { status: 503 }));
  await expect(ice("relay")).rejects.toMatchObject({ code: "relay_unavailable" });
  const [server] = await iceProvider({ TURN_SECRET: "test", TURN_URLS: "turn:127.0.0.1:3478" })(
    "relay",
  );
  expect(server.credential).toBe(
    createHmac("sha1", "test").update(server.username!).digest("base64"),
  );
  expect(Number(server.username!.split(":")[0])).toBeGreaterThan(Date.now() / 1000);
  await expect(iceProvider({})("relay")).rejects.toThrow("not configured");
});

it("does not advertise an unavailable native RTC runtime or lock out chunk downloads", async () => {
  const { from, cleanup } = pair();
  const unavailable = vi.spyOn(rtc, "nodeRtc").mockRejectedValue(Error("missing binary"));
  const opened = await from({ op: "open", path: "source.bin" });
  if (opened.op !== "open") throw Error("expected open");
  try {
    expect(opened.rtc).toBeUndefined();
    expect(unavailable).toHaveBeenCalled();
    await expect(
      from.peer!.command({ op: "offer", route: "direct", servers: [], id: opened.id }),
    ).rejects.toThrow(/unavailable/);
    expect((await from({ op: "read", id: opened.id, offset: 0 })).op).toBe("read");
  } finally {
    await from({ op: "cancel", id: opened.id });
    cleanup();
  }
});

it("excludes the initial data channel handshake from a route comparison", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const peer = new Peer(await rtc.nodeRtc(), "direct", []);
  try {
    vi.spyOn(peer, "ready").mockImplementation(() => {
      now += 600;
      return Promise.resolve();
    });
    vi.spyOn(peer, "exchange").mockImplementation((offset, data = new Uint8Array()) => {
      if (!now) now += 600;
      now += data.length ? 140 : 80;
      return Promise.resolve({ offset, data });
    });
    const result = await peer.probe();
    expect(result.rtt).toBe(80);
    expect(result.bytesPerSecond).toBeCloseTo(131072000 / 60);
  } finally {
    peer.close();
  }
});

function pair() {
  const root = mkdtempSync(join(tmpdir(), "rtc-"));
  const dest = join(root, "dest");
  mkdirSync(dest);
  const data = randomBytes(TRANSFER_CHUNK * 2 + 25);
  writeFileSync(join(root, "source.bin"), data);
  const a = new AbortController(),
    b = new AbortController();
  const from = localEndpoint(root, root, a.signal);
  const to = localEndpoint(root, dest, b.signal);
  from.peer!.ice = to.peer!.ice = iceProvider({ AGENT_TEAM_STUN: "" });
  return {
    root,
    dest,
    data,
    a,
    b,
    from,
    to,
    cleanup: () => rmSync(root, { force: true, recursive: true, maxRetries: 5 }),
  };
}

it("crosses two real peers in binary fragments without returning file contents to the coordinator", async () => {
  const { from, to, dest, data, cleanup } = pair();
  try {
    const commands = vi.spyOn(from.peer!, "command");
    const answer = vi.spyOn(to.peer!, "command");
    const receipt = await copyFile(from, to, "source.bin", () => {});
    expect(commands.mock.calls.map(([q]) => q.op)).toEqual([
      "answer",
      "push",
      "push",
      "push",
      "drop",
    ]);
    expect(answer.mock.calls.map(([q]) => q.op)).toEqual(["offer", "accept", "drop"]);
    for (const result of commands.mock.results)
      expect(JSON.stringify(await result.value).length).toBeLessThan(32768);
    expect(readFileSync(join(dest, receipt.path)).equals(data)).toBe(true);
    expect(receipt.sha256).toBe(createHash("sha256").update(data).digest("hex"));
  } finally {
    cleanup();
  }
});

it("replays a lost receipt across a second connection without hashing or writing twice", async () => {
  const { from, to, dest, data, cleanup } = pair();
  const routes: string[] = [];
  for (const endpoint of [from, to]) {
    const peer = endpoint.peer!;
    const call = peer.command;
    peer.ice = () => Promise.resolve([]);
    peer.command = async (q) => {
      // Simulate a second path on loopback so CI needs no TURN account.
      if (q.op === "drop" && q.route === "direct") return { op: "ok" };
      const result = await call("route" in q ? { ...q, route: "direct" } : q);
      if (q.op === "push") {
        routes.push(q.route + "@" + q.offset);
        if (q.route === "direct" && q.offset === TRANSFER_CHUNK && result.op === "sent")
          return { op: "lost" };
      }
      return result;
    };
  }
  try {
    const receipt = await copyFile(from, to, "source.bin", () => {});
    expect(routes).toEqual(["direct@0", "direct@262144", "relay@262144", "relay@524288"]);
    expect(readFileSync(join(dest, receipt.path)).equals(data)).toBe(true);
  } finally {
    cleanup();
  }
});

it("performs same-device delivery without a connection or credentials", async () => {
  const { from, root, dest, data, a, cleanup } = pair();
  const local = localEndpoint(root, dest, a.signal);
  const issue = vi.spyOn(local.peer!, "ice");
  const push = vi.spyOn(from.peer!, "command");
  try {
    const receipt = await copyFile(from, local, "source.bin", () => {});
    expect(issue).not.toHaveBeenCalled();
    expect(push.mock.calls.map(([q]) => q.op)).toEqual(["local", "local", "local"]);
    expect(readFileSync(join(dest, receipt.path)).equals(data)).toBe(true);
  } finally {
    cleanup();
  }
});

it("rebinds only a lost channel on the same live device pair", async () => {
  const { root, dest, data, a, b, cleanup } = pair();
  const ice = iceProvider({ AGENT_TEAM_STUN: "" });
  const from = localEndpoint(root, root, a.signal, ice, "one", "a".repeat(64), true);
  const to = localEndpoint(root, dest, b.signal, ice, "two", "b".repeat(64), true);
  const pushes: { link: string; channel: string }[] = [];
  const pool = from.peer!.pool!;
  from.peer!.pool = async (owner, q) => {
    if (q.op === "push") {
      pushes.push(q);
      if (pushes.length === 1) return pool(owner, { ...q, channel: crypto.randomUUID() });
    }
    return pool(owner, q);
  };
  try {
    const receipt = await copyFile(from, to, "source.bin", () => {});
    expect(readFileSync(join(dest, receipt.path)).equals(data)).toBe(true);
    expect(pushes.length).toBeGreaterThan(1);
    expect(pushes[0].link).toBe(pushes[1].link);
    expect(pushes[0].channel).not.toBe(pushes[1].channel);
  } finally {
    a.abort();
    b.abort();
    cleanup();
  }
}, 20000);

it("pipelines four real RTC blocks and resumes a lost window over the same authorized handles", async () => {
  const { root, dest, a, b, cleanup } = pair();
  const window = 4 * TRANSFER_CHUNK;
  const bytes = randomBytes(window * 2 + 17);
  const ice = iceProvider({ AGENT_TEAM_STUN: "" });
  const from = localEndpoint(root, root, a.signal, ice, "one", "a".repeat(64), true);
  const to = localEndpoint(root, dest, b.signal, ice, "two", "b".repeat(64), true);
  const source = Object.assign(vi.fn(from), { peer: from.peer });
  const target = Object.assign(vi.fn(to), { peer: to.peer });
  const pushes: number[][] = [];
  const pool = from.peer!.pool!;
  from.peer!.pool = async (owner, q) => {
    const result = await pool(owner, q);
    if (q.op === "push") {
      pushes.push([q.offset, q.count ?? 1]);
      if (q.offset === window && result.op === "sent")
        throw new PeerFailure("relay_unavailable", "Simulated route outage");
    }
    return result;
  };
  try {
    writeFileSync(join(root, "source.bin"), bytes);
    const receipt = await copyFile(source, target, "source.bin", () => {});
    expect(pushes).toEqual([
      [0, 4],
      [window, 4],
    ]);
    expect(receipt.sha256).toEqual(createHash("sha256").update(bytes).digest("hex"));
    expect(readFileSync(join(dest, receipt.path)).equals(bytes)).toBe(true);
    expect(source.mock.calls.filter(([q]) => q.op === "open")).toHaveLength(1);
    expect(target.mock.calls.filter(([q]) => q.op === "create")).toHaveLength(1);
    expect(source.mock.calls.find(([q]) => q.op === "read")?.[0]).toMatchObject({
      offset: window,
      resume: true,
    });
    expect(target.mock.calls.find(([q]) => q.op === "write")?.[0]).toMatchObject({
      offset: window,
      resume: true,
    });
  } finally {
    a.abort();
    b.abort();
    cleanup();
  }
}, 20000);

it("rejects a revoked send before the next push and removes partial files", async () => {
  const { from, to, dest, cleanup } = pair();
  let allowed = true;
  const command = from.peer!.command;
  const push = vi.fn(async (...args: Parameters<typeof command>) => {
    const result = await command(...args);
    if (result.op === "sent") allowed = false;
    return result;
  });
  from.peer!.command = push;
  const target = vi.fn(to);
  Object.assign(target, { peer: to.peer });
  try {
    await expect(
      copyFile(from, target, "source.bin", () => {
        if (!allowed) throw Error("revoked");
      }),
    ).rejects.toThrow("revoked");
    expect(push.mock.calls.filter(([q]) => q.op === "push")).toHaveLength(1);
    const first = target.mock.calls[0][0];
    if (first.op !== "create") throw Error("no target");
    expect(existsSync(join(dest, first.dir, first.name))).toBe(false);
    expect(target.mock.calls.map(([q]) => q.op)).toEqual(["create", "cancel"]);
  } finally {
    cleanup();
  }
});

it("only offers an existing handle in its own execution scope and rejects untrusted relay configuration", async () => {
  const { from, root, b, cleanup } = pair();
  const opened = await from({ op: "open", path: "source.bin" });
  if (opened.op !== "open") throw Error("no source");
  const { id } = opened;
  try {
    const other = localEndpoint(root, root, b.signal);
    const mint = vi.spyOn(other.peer!, "ice");
    const denied = await handleTransfer(
      new URL("https://example.test/api/transfer?ws=two"),
      Buffer.from(JSON.stringify({ op: "offer", id, route: "relay" })),
      () => other,
    );
    expect(denied.status).toBe(410);
    expect(mint).not.toHaveBeenCalled();
    await expect(
      other.peer!.command({ op: "offer", id, route: "direct", servers: [] }),
    ).rejects.toThrow("Unknown");
    const request = (body: object) =>
      handleTransfer(
        new URL("https://example.test/api/transfer?ws=one"),
        Buffer.from(JSON.stringify(body)),
        () => from,
      );
    expect((await request({ op: "offer", id, route: "direct", servers: [] })).status).toBe(400);
    expect((await request({ op: "accept", id, route: "direct", sdp: "arbitrary" })).status).toBe(
      400,
    );
    expect((await request({ op: "push", id, route: "direct", offset: 0 })).status).toBe(400);
    expect((await request({ op: "offer", id, route: "direct" })).status).toBe(200);
  } finally {
    await from({ op: "cancel", id });
    cleanup();
  }
});
