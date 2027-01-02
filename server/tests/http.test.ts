// Auth and HttpHandler on an ephemeral loopback port: cookie validation,
// login, static files with gzip, uploads and debug snapshots.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { execFileSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as zlib from "zlib";
import { expectPrivate } from "./private-files";
import { Auth } from "../local/auth";
import { HttpHandler } from "../local/http";
import type { AuthConfig } from "../local/config/config";
import type { RemoteHost } from "../core/remote";

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

let base: string;
let web: string;
let uploads: string;
let server: http.Server;
let port: number;
let authConfig: AuthConfig | null;
let handler: HttpHandler;

const AUTH: AuthConfig = {
  username: "u",
  password: "p",
  session_secret: "s1",
  max_age_days: 1,
};

function request(
  pathname: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: opts.method ?? "GET",
        headers: opts.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

const sign = (secret: string, payload: string) =>
  crypto.createHmac("sha256", secret).update(payload).digest("hex");

async function login(): Promise<string> {
  const res = await request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "username=u&password=p",
  });
  expect(res.status).toBe(302);
  expect(res.headers.location).toBe("./");
  return String(res.headers["set-cookie"]?.[0]).split(";")[0];
}

beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-team-http-"));
  web = path.join(base, "web");
  uploads = path.join(base, "uploads");
  fs.mkdirSync(path.join(web, "assets"), { recursive: true });
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(web, "index.html"), "<html>app</html>");
  fs.writeFileSync(path.join(web, "assets", "app.js"), "console.log('a');".repeat(200));
  fs.writeFileSync(path.join(web, "logo.png"), "png-bytes");
  authConfig = { ...AUTH };
  const auth = new Auth(() => authConfig);
  handler = new HttpHandler(auth, web, uploads, base);
  server = http.createServer((req, res) => handler.handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as net.AddressInfo).port;
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(base, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it("forwards a remote subdirectory diff without looking up the local pull request", async () => {
  const lookup = vi.fn(() => Promise.reject(new Error("Unexpected PR lookup")));
  const remoteRequest = vi.fn(() => Promise.resolve({ files: [] }));
  const remote = { connected: true, request: remoteRequest } as unknown as RemoteHost;
  const handler = new HttpHandler(
    new Auth(() => null),
    web,
    uploads,
    base,
    () => "/workspace",
    lookup,
    undefined,
    undefined,
    undefined,
    () => remote,
  );
  const remoteHttp = http.createServer((req, res) => handler.handle(req, res));
  await new Promise<void>((resolve) => remoteHttp.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = remoteHttp.address() as net.AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/diff?ws=sample&dir=child`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ files: [] });
    expect(lookup).not.toHaveBeenCalled();
    expect(remoteRequest).toHaveBeenCalledExactlyOnceWith(
      "file",
      expect.objectContaining({ op: "/api/diff", query: { ws: "sample", dir: "child" } }),
    );
  } finally {
    await new Promise<void>((resolve) => remoteHttp.close(() => resolve()));
  }
});

describe("session cookies", () => {
  it("accept a fresh login and reject tampered, expired, malformed and re-keyed cookies", async () => {
    const cookie = await login();
    expect((await request("/", { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await request("/")).status).toBe(302);

    const value = cookie.slice("agent_team_session=".length);
    const [user, expires, sig] = value.split(":");
    const flipped = sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0");
    const past = String(Date.now() - 1000);
    const bad = [
      `${user}:${expires}:${flipped}`,
      `${user}:${past}:${sign("s1", `${user}:${past}`)}`,
      `${user}:${expires}`,
      `${user}:soon:${sign("s1", `${user}:soon`)}`,
      `${user}:${expires}:${sig.slice(0, 10)}`,
      `admin:${expires}:${sig}`,
    ];
    for (const v of bad) {
      const res = await request("/", { headers: { Cookie: `agent_team_session=${v}` } });
      expect(res.status, v).toBe(302);
      expect(res.headers.location).toBe("login");
    }
    // Among other cookies, with spaces around it.
    expect((await request("/", { headers: { Cookie: `a=b;  ${cookie} ; c=d` } })).status).toBe(200);

    // config.toml hot-reloads: a new secret signs out every session.
    authConfig = { ...AUTH, session_secret: "s2" };
    expect((await request("/", { headers: { Cookie: cookie } })).status).toBe(302);
    authConfig = { ...AUTH };
  });

  it("show the error on a wrong password, refuse other methods and oversized bodies", async () => {
    const wrong = await request("/login", {
      method: "POST",
      body: "username=u&password=nope",
    });
    expect(wrong.status).toBe(200);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect(wrong.body.toString()).toContain("用户名或密码错误");
    expect((await request("/login")).body.toString()).toContain('<form method="POST"');
    expect((await request("/login", { method: "PUT" })).status).toBe(405);
    const big = await request("/login", { method: "POST", body: "x".repeat(20_000) }).catch(() => ({
      status: 413,
    }));
    expect(big.status).toBe(413);
  });

  it("let everything through when auth is off", async () => {
    authConfig = null;
    try {
      expect((await request("/")).status).toBe(200);
      expect((await request("/login")).status).toBe(404);
    } finally {
      authConfig = { ...AUTH };
    }
  });
});

describe("static files", () => {
  it.each([
    ["br, *;q=1, gzip;q=0", "/assets/app.js", 200, undefined],
    ["gzip;q=0.1, identity;q=1", "/assets/app.js", 200, undefined],
    ["*;q=0, gzip;q=1", "/assets/app.js", 200, "gzip"],
    ["*;q=0", "/assets/app.js", 406, undefined],
    ["gzip, identity;q=0", "/logo.png", 406, undefined],
    ["gzip;q=0, identity;q=0", "/assets/app.js", 406, undefined],
  ])("negotiates %s for %s", async (encoding, url, status, contentEncoding) => {
    const cookie = await login();
    const res = await request(url, { headers: { Cookie: cookie, "Accept-Encoding": encoding } });
    expect(res.status).toBe(status);
    expect(res.headers["content-encoding"]).toBe(contentEncoding);
    expect(res.headers.vary).toBe("Accept-Encoding");
  });

  it("gzip text assets for clients that accept it, and re-compress after a rebuild", async () => {
    const cookie = await login();
    const file = path.join(web, "assets", "app.js");
    const gz = await request("/assets/app.js", {
      headers: { Cookie: cookie, "Accept-Encoding": "br, gzip" },
    });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers.vary).toBe("Accept-Encoding");
    expect(gz.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(zlib.gunzipSync(gz.body).toString()).toBe(fs.readFileSync(file, "utf-8"));

    const plain = await request("/assets/app.js", { headers: { Cookie: cookie } });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toBe(fs.readFileSync(file, "utf-8"));

    const png = await request("/logo.png", {
      headers: { Cookie: cookie, "Accept-Encoding": "gzip" },
    });
    expect(png.headers["content-encoding"]).toBeUndefined();
    expect(png.headers["content-type"]).toBe("image/png");

    fs.writeFileSync(file, "console.log('rebuilt');");
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    const again = await request("/assets/app.js", {
      headers: { Cookie: cookie, "Accept-Encoding": "gzip" },
    });
    expect(zlib.gunzipSync(again.body).toString()).toBe("console.log('rebuilt');");
  });

  it("serve index.html at the root, 404 missing files and never leave the web dir", async () => {
    const cookie = await login();
    const root = await request("/", { headers: { Cookie: cookie } });
    expect(root.body.toString()).toBe("<html>app</html>");
    expect(root.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect((await request("/nope.js", { headers: { Cookie: cookie } })).status).toBe(404);
    fs.writeFileSync(path.join(base, "config.toml"), "secret");
    for (const p of ["/../config.toml", "/%2e%2e/config.toml", "/assets/..%2f..%2fconfig.toml"]) {
      const res = await request(p, { headers: { Cookie: cookie } });
      expect(res.body.toString(), p).not.toContain("secret");
    }
  });

  it("identify the build by index.html", () => {
    expect(handler.buildId()).toBe(
      crypto.createHash("sha1").update("<html>app</html>").digest("hex").slice(0, 12),
    );
  });
});

describe("settings", () => {
  it.each([
    ['cursor.api_key = "private"', "cursor", { api_key: null }],
    ['cursor = { api_key = "private" }', "cursor", { api_key: null }],
    ['projects.model = "deepseek-v4-pro"', "projects", { model: null }],
    [
      '[auth]\nusername="u"\npassword="p"\nsession_secret="s"',
      "auth",
      { password: "&".repeat(2800) },
    ],
  ] as const)(
    "rejects unsafe edits to %s without overwriting the file",
    async (raw, section, values) => {
      const file = path.join(base, "config.toml");
      fs.writeFileSync(file, raw);
      const headers = {
        "x-agent-team": "settings",
        cookie: await login(),
        origin: "http://127.0.0.1:" + port,
        "content-type": "application/json",
      };
      const read = await request("/api/settings", { headers });
      const { version } = JSON.parse(read.body.toString()) as { version: string };
      const response = await request("/api/settings", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ version, changes: [{ section, values }] }),
      });
      expect(response.status).toBe(400);
      expect(fs.readFileSync(file, "utf8")).toBe(raw);
    },
  );

  it("guards reads and writes, edits only requested fields and rejects stale drafts", async () => {
    const file = path.join(base, "config.toml");
    const raw = [
      "# keep",
      "[workspace]",
      "archive_after_days = 14 # days",
      "[auth]",
      'username="u"',
      'password="private1"',
      'session_secret="private2"',
      '[providers."my.llm"]',
      'api_key="private3"',
      'base_url="https://example.org/?token=private4"',
      "[browser]",
      'ws_endpoint="ws://localhost/private5"',
      'token="private6"',
      "[custom]",
      "other=123",
      "",
    ].join("\r\n");
    fs.writeFileSync(file, raw);
    const headers = {
      "x-agent-team": "settings",
      cookie: await login(),
      origin: "http://127.0.0.1:" + port,
      "content-type": "application/json",
    };
    const endpoint = "/api/settings";
    expect((await request(endpoint)).status).toBe(302);
    expect(
      (await request(endpoint, { headers: { ...headers, origin: "https://other.test" } })).status,
    ).toBe(403);
    const read = await request(endpoint, { headers });
    expect(read.status).toBe(200);
    expect(read.body.toString()).not.toContain("private");
    const { version } = JSON.parse(read.body.toString()) as { version: string };
    const save = (changes: unknown[], v = version) =>
      request(endpoint, {
        headers,
        method: "PATCH",
        body: JSON.stringify({ version: v, changes }),
      });
    for (const change of [
      { section: "auth", values: { session_secret: "bad" } },
      { section: "auth", values: { username: "invalid:name" } },
      { section: "workspace", values: { archive_after_days: -1 } },
      { section: "browser", values: { socket: "/tmp/socket" } },
      { section: "providers", name: "my.llm", values: { base_url: "https://other.test" } },
      { section: "projects", values: { model: "unknown" } },
    ])
      expect((await save([change])).status).toBe(400);
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
    const updates = [
      { section: "workspace", values: { archive_after_days: 0 } },
      { section: "providers", name: "my.llm", values: { api_key: "private7" } },
      { section: "accounts", name: "work", values: { oauth_token: "private8" } },
      { section: "auth", values: { max_age_days: 7 } },
    ];
    const saved = await save(updates);
    expect(saved.status).toBe(200);
    expectPrivate(file);
    expect(saved.body.toString()).not.toContain("private");
    const result = fs.readFileSync(file, "utf8");
    expect(result).toContain(
      raw
        .replace("14 # days", "0 # days")
        .replace("private3", "private7")
        .replace("[providers", "max_age_days = 7\r\n[providers"),
    );
    expect(result).toContain('oauth_token = "private8"');
    expect((await save(updates)).status).toBe(409);
    const fresh = JSON.parse(saved.body.toString()) as { version: string };
    expect(
      (await save([{ section: "accounts", name: "work", values: null }], fresh.version)).status,
    ).toBe(200);
    expect(fs.readFileSync(file, "utf8")).not.toContain("private8");
  });
});

describe("uploads and snapshots", () => {
  it("serves a generated URL even when the original extension is unsuitable", async () => {
    const cookie = await login();
    const name = "capture.png # fragment";
    const saved = await request("/upload", {
      method: "POST",
      headers: { Cookie: cookie, "x-filename": name, "Content-Type": "image/png" },
      body: "png data",
    });
    const result = JSON.parse(saved.body.toString()) as { name: string; url: string };
    expect(result.name).toBe(name);
    expect(result.url).toMatch(/^uploads\/\d+-[a-z0-9]+\.png$/);
    const back = await request(`/${result.url}`, { headers: { Cookie: cookie } });
    expect(back.headers["content-type"]).toBe("image/png");
    expect(back.body.toString()).toBe("png data");
  });

  it("hides a partial upload and cleans up after the client aborts", async () => {
    const cookie = await login();
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/upload",
      method: "POST",
      headers: { Cookie: cookie },
    });
    req.on("error", () => {});
    req.write("first chunk");
    const partial = () => fs.readdirSync(uploads).filter((file) => file.startsWith(".partial-"));
    try {
      await vi.waitFor(() => expect(partial()).toHaveLength(1));
      expect(
        (await request(`/uploads/${partial()[0]}`, { headers: { Cookie: cookie } })).status,
      ).toBe(404);
      expect(
        (await request(`/uploads/${partial()[0].toUpperCase()}`, { headers: { Cookie: cookie } }))
          .status,
      ).toBe(404);
    } finally {
      req.destroy();
    }
    await vi.waitFor(() => expect(partial()).toEqual([]));
  });

  it("rejects an oversized snapshot without publishing it", async () => {
    const cookie = await login();
    const dir = path.join(base, ".yoke", "debug");
    fs.mkdirSync(dir, { recursive: true });
    const before = fs.readdirSync(dir);
    const res = await request("/debug/snapshot", {
      method: "POST",
      headers: { Cookie: cookie },
      body: Buffer.alloc(8 * 1024 * 1024 + 1),
    });
    expect(res.status).toBe(413);
    expect(fs.readdirSync(dir)).toEqual(before);
  });

  it("store an upload under a fresh name inside uploads/ and serve it back", async () => {
    const cookie = await login();
    const noName = await request("/upload", {
      method: "POST",
      headers: { Cookie: cookie },
      body: "img",
    });
    const a = JSON.parse(noName.body.toString()) as { url: string; name: string };
    expect(a.name).toBe("image.jpg");
    expect(a.url).toMatch(/^uploads\/\d+-[a-z0-9]+\.jpg$/);

    const evil = await request("/upload", {
      method: "POST",
      headers: { Cookie: cookie, "x-filename": "../../escape.sh" },
      body: "#!/bin/sh",
    });
    const b = JSON.parse(evil.body.toString()) as { url: string };
    expect(b.url).toMatch(/^uploads\/\d+-[a-z0-9]+\.sh$/);
    expect(fs.existsSync(path.join(base, "escape.sh"))).toBe(false);
    expect(fs.readFileSync(path.join(uploads, path.basename(b.url)), "utf-8")).toBe("#!/bin/sh");

    const back = await request(`/${a.url}`, { headers: { Cookie: cookie } });
    expect(back.body.toString()).toBe("img");
    expect(back.headers["content-security-policy"]).toBe("sandbox");
    expect((await request("/uploads/none.png", { headers: { Cookie: cookie } })).status).toBe(404);
    expect((await request(`/${a.url}`)).status).toBe(302);
  });

  it("write a layout snapshot under .yoke/debug", async () => {
    const cookie = await login();
    const res = await request("/debug/snapshot", {
      method: "POST",
      headers: { Cookie: cookie },
      body: '{"x":1}',
    });
    const { path: rel } = JSON.parse(res.body.toString()) as { path: string };
    expect(rel).toMatch(/^\.yoke\/debug\/snapshot-.*\.json$/);
    expect(fs.readFileSync(path.join(base, rel), "utf-8")).toBe('{"x":1}');
  });
});

describe("file previews", () => {
  let cookie: string;
  let dir: string;
  beforeAll(async () => {
    cookie = await login();
    dir = path.join(base, "preview");
    fs.mkdirSync(dir);
  });
  const get = (route: string, p: string) =>
    request(`/api/${route}?path=${encodeURIComponent(p)}`, { headers: { Cookie: cookie } });

  it("refuse a file that cannot be opened, and keep serving", async () => {
    const locked = path.join(dir, "locked.png");
    fs.writeFileSync(locked, "png");
    if (process.platform === "win32") {
      execFileSync("icacls.exe", [locked, "/deny", "*S-1-1-0:(RD)"]);
    } else fs.chmodSync(locked, 0o000);
    expect((await get("file", locked)).status).toBe(200);
    expect((await get("file/raw", locked)).status).toBe(403);
    expect((await get("file/raw", locked)).status).toBe(403);
    expect((await request("/", { headers: { Cookie: cookie } })).status).toBe(200);
  });

  it("do not open a pipe or a device, which would block the server", async () => {
    const special = process.platform === "win32" ? "\\\\.\\NUL" : path.join(dir, "pipe");
    if (process.platform !== "win32") execFileSync("mkfifo", [special]);
    for (const route of ["file", "file/raw"]) {
      const view = await get(route, special);
      expect(view.status).toBe(400);
      expect(JSON.parse(view.body.toString())).toMatchObject({ error: "Not a regular file" });
    }
  });

  it("refuses large Raw links at the boundary and allows smaller files", async () => {
    const file = path.join(dir, "raw.bin");
    fs.writeFileSync(file, "");
    fs.truncateSync(file, 16 * 1024 * 1024);
    expect((await get("file/raw", file)).status).toBe(413);
    fs.truncateSync(file, 10 * 1024 * 1024);
    expect((await get("file/raw", file)).status).toBe(413);
    fs.truncateSync(file, 10 * 1024 * 1024 - 1);
    expect((await get("file/raw", file)).body.length).toBe(10 * 1024 * 1024 - 1);
  });

  it("close the file when a download is cancelled", async () => {
    const big = path.join(dir, "big.bin");
    fs.writeFileSync(big, Buffer.alloc(10 * 1024 * 1024 - 1));
    const actual = await vi.importActual<typeof fs>("fs");
    const opened: number[] = [];
    for (let i = 0; i < 3; i++) {
      vi.mocked(fs.createReadStream).mockImplementationOnce((file, options) => {
        const stream = actual.createReadStream(file, options);
        if (file === big) stream.once("open", (fd) => opened.push(fd));
        return stream;
      });
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.get(
          {
            host: "127.0.0.1",
            port,
            path: `/api/file/raw?path=${encodeURIComponent(big)}`,
            headers: { Cookie: cookie },
            agent: false,
          },
          (res) => res.once("data", () => (req.destroy(), resolve(res.statusCode))),
        );
        req.on("error", reject);
      });
      expect(status).toBe(200);
      expect(opened).toHaveLength(i + 1);
      if (process.platform !== "linux") {
        const fd = opened[i];
        await vi.waitFor(() =>
          expect(() => fs.fstatSync(fd)).toThrow(expect.objectContaining({ code: "EBADF" })),
        );
      }
    }
    if (process.platform === "linux") {
      const openOnBig = () =>
        fs.readdirSync("/proc/self/fd").filter((fd) => {
          try {
            return fs.readlinkSync(`/proc/self/fd/${fd}`) === big;
          } catch {
            return false;
          }
        }).length;
      await vi.waitFor(() => expect(openOnBig()).toBe(0));
    }
  });

  it("list folders first even when the listing is cut short", async () => {
    const crowd = path.join(dir, "crowd");
    fs.mkdirSync(path.join(crowd, "zz-sub"), { recursive: true });
    for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(crowd, `f${i}`), "");
    const view = JSON.parse((await get("file", crowd)).body.toString()) as {
      entries: Array<{ name: string; dir: boolean }>;
      truncated: boolean;
    };
    expect(view.truncated).toBe(true);
    expect(view.entries[0]).toMatchObject({ name: "zz-sub", dir: true });
  });

  it("supports HEAD, Range 206, If-None-Match 304, and 416 for large PDFs", async () => {
    const pdf = path.join(dir, "study.pdf");
    const content = Buffer.alloc(11 * 1024 * 1024, 0x20);
    Buffer.from("%PDF-1.7\nhello").copy(content, 0);
    Buffer.from("tail-bytes").copy(content, content.length - 10);
    fs.writeFileSync(pdf, content);

    const request = (method: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>(
        (resolve, reject) => {
          const req = http.request(
            {
              method,
              host: "127.0.0.1",
              port,
              path: `/api/file/raw?path=${encodeURIComponent(pdf)}`,
              headers: { Cookie: cookie, ...headers },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (chunk: Buffer) => chunks.push(chunk));
              res.on("end", () =>
                resolve({
                  status: res.statusCode ?? 0,
                  headers: res.headers,
                  body: Buffer.concat(chunks),
                }),
              );
            },
          );
          req.on("error", reject);
          req.end();
        },
      );

    // Un-ranged GET still enforces RAW_LIMIT for non-ranged legacy consumers.
    expect((await request("GET")).status).toBe(413);

    const head = await request("HEAD");
    expect(head.status).toBe(200);
    expect(head.headers["accept-ranges"]).toBe("bytes");
    expect(head.headers["content-type"]).toBe("application/pdf");
    expect(head.headers["x-file-size"]).toBe(String(content.length));
    const etag = head.headers.etag;
    expect(typeof etag).toBe("string");

    const notModified = await request("GET", { "If-None-Match": etag! });
    expect(notModified.status).toBe(304);

    const first = await request("GET", { Range: "bytes=0-13" });
    expect(first.status).toBe(206);
    expect(first.headers["content-range"]).toBe(`bytes 0-13/${content.length}`);
    expect(first.body.toString("utf8")).toBe("%PDF-1.7\nhello");

    const suffix = await request("GET", { Range: "bytes=-10" });
    expect(suffix.status).toBe(206);
    expect(suffix.headers["content-range"]).toBe(
      `bytes ${content.length - 10}-${content.length - 1}/${content.length}`,
    );
    expect(suffix.body.toString("utf8")).toBe("tail-bytes");

    const oob = await request("GET", { Range: `bytes=${content.length}-` });
    expect(oob.status).toBe(416);
    expect(oob.headers["content-range"]).toBe(`bytes */${content.length}`);
  });
});
