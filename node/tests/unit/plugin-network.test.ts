import { createSign, generateKeyPairSync } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pluginCommandResult,
  pluginControlResult,
  pluginRuntime,
  pluginViewResult,
  webAppActionResult,
  type PluginTool,
} from "agent-team-wire/protocol/plugin";
import { Plugins } from "../../src/plugins/runtime";
import { runScript, testProbe } from "../../src/plugins/runner";
import { webAppFetch } from "../../src/plugins/fetch";

const fixture = fileURLToPath(new URL("../fixtures/project-plugin", import.meta.url));
const roots: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

// Minimal self-signed X.509 v3 certificate (ECDSA P-256, SAN = IP 93.184.216.34 + DNS api.example.test)
// so TLS + HTTP CONNECT proxy tests run offline with zero external tools.
function generateTestCert() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const derLen = (len: number) => {
    if (len < 128) return Buffer.from([len]);
    const bytes: number[] = [];
    for (let n = len; n > 0; n >>= 8) bytes.unshift(n & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };
  const tlv = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
  };
  const oid = (nums: number[]) => {
    const out = [nums[0] * 40 + nums[1]];
    for (let i = 2; i < nums.length; i++) {
      let n = nums[i];
      const enc = [n & 0x7f];
      while ((n >>= 7) > 0) enc.unshift(0x80 | (n & 0x7f));
      out.push(...enc);
    }
    return tlv(0x06, Buffer.from(out));
  };
  const int = (bytes: Buffer) =>
    tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
  const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
  const set = (...parts: Buffer[]) => tlv(0x31, ...parts);
  const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
  const utc = (s: string) => tlv(0x17, Buffer.from(s, "ascii"));
  const ctx = (tag: number, ...parts: Buffer[]) => tlv(0xa0 | tag, ...parts);

  const ecdsaSha256 = seq(oid([1, 2, 840, 10045, 4, 3, 2]));
  const cn = seq(set(seq(oid([2, 5, 4, 3]), utf8("api.example.test"))));
  const validity = seq(utc("250101000000Z"), utc("350101000000Z"));
  const sanValue = seq(
    tlv(0x82, Buffer.from("api.example.test", "ascii")),
    tlv(0x87, Buffer.from([93, 184, 216, 34])),
  );
  const basicConstraints = seq(oid([2, 5, 29, 19]), tlv(0x04, seq(tlv(0x01, Buffer.from([0xff])))));
  const sanExt = seq(oid([2, 5, 29, 17]), tlv(0x04, sanValue));
  const extensions = ctx(3, seq(basicConstraints, sanExt));

  const tbs = seq(
    ctx(0, int(Buffer.from([2]))), // v3
    int(Buffer.from([0x12, 0x34, 0x56, 0x78])),
    ecdsaSha256,
    cn,
    validity,
    cn,
    spki,
    extensions,
  );
  const sig = createSign("sha256").update(tbs).sign(privateKey);
  const certDer = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const certPem =
    "-----BEGIN CERTIFICATE-----\n" +
    certDer.toString("base64").replace(/.{1,64}/g, "$&\n") +
    "-----END CERTIFICATE-----\n";
  return { certPem, keyPem };
}

function listenServer(server: http.Server | https.Server) {
  return new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
}

function sample(proxy?: () => string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "project-plugin-net-"));
  roots.push(root);
  cpSync(fixture, join(root, ".agent-team"), { recursive: true });
  const scope = { root, projectId: "net-test" };
  const plugins = new Plugins(root, undefined, proxy);
  cleanups.push(() => plugins.close());
  const control = async (name: PluginTool, args: Record<string, unknown> = {}) =>
    pluginControlResult.parse(await plugins.request(scope, { op: "control", name, args }));
  const apply = async () => {
    const result = await control("plugin_apply");
    expect(result.runtime?.approval?.state).toBe("pending");
    return result.runtime!.approval!;
  };
  const decide = async (card: Awaited<ReturnType<typeof apply>>, decision: "approve" | "reject") =>
    pluginRuntime.parse(
      await plugins.request(scope, {
        op: "decide",
        request: {
          type: "plugin_decide",
          workspaceId: "cockpit",
          id: card.id,
          hash: card.hash,
          decision,
        },
      }),
    );
  return { root, scope, plugins, control, apply, decide };
}

describe("Node plugin proxy, stderr diagnostics and web_app fetch", () => {
  it("propagates hot-reloaded node proxy to scripts and non-loopback HTTP probes while isolating network=false", async () => {
    let proxyHits = 0;
    const proxyServer = http.createServer((req, res) => {
      proxyHits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ proxiedUrl: req.url, hits: proxyHits }));
    });
    const proxyPort = await listenServer(proxyServer);
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          proxyServer.closeAllConnections();
          proxyServer.close(() => r());
        }),
    );

    let activeProxy: string | undefined = undefined;
    const { root, scope, plugins, apply, decide } = sample(() => activeProxy);
    const scriptPath = join(root, ".agent-team", "scripts", "status.mjs");
    writeFileSync(
      scriptPath,
      `const res = await fetch("http://93.184.216.34/ping");
const data = await res.json();
console.log(JSON.stringify({ text: JSON.stringify({ envProxy: process.env.NODE_USE_ENV_PROXY, noProxy: process.env.NO_PROXY, data }) }));`,
    );

    const card = await apply();
    await decide(card, "approve");

    // Hot-reload proxy after plugin activation.
    activeProxy = `http://127.0.0.1:${proxyPort}`;
    const reply = pluginCommandResult.parse(
      await plugins.request(scope, {
        op: "command",
        content: "/status",
        workspaceId: "cockpit",
        requestId: crypto.randomUUID(),
      }),
    );
    const parsed = JSON.parse(reply.text!) as {
      envProxy: string;
      noProxy: string;
      data: { proxiedUrl: string };
    };
    expect(parsed.envProxy).toBe("1");
    expect(parsed.noProxy).toContain("127.0.0.1");
    expect(parsed.noProxy).toContain("localhost");
    expect(parsed.data.proxiedUrl).toBe("http://93.184.216.34/ping");

    // Non-loopback HTTP probe also uses the configured proxy.
    const up = await testProbe(
      { id: "ext", type: "http", url: "http://93.184.216.34/health" },
      { manifest: { id: "t", version: "1" }, files: {} },
      () => root,
      activeProxy,
    );
    expect(up).toBe(true);
    expect(proxyHits).toBe(2);

    // network: false MUST NOT receive proxy env vars or --allow-net.
    const gateFile = join(root, "gate-check.mjs");
    writeFileSync(
      gateFile,
      `console.log(JSON.stringify({
        hasHttpProxy: Boolean(process.env.HTTP_PROXY),
        hasHttpsProxy: Boolean(process.env.HTTPS_PROXY),
        hasNodeUseEnvProxy: Boolean(process.env.NODE_USE_ENV_PROXY),
      }));`,
    );
    const gateResult = await runScript(
      root,
      { script: "gate-check.mjs" },
      { manifest: { id: "t", version: "1" }, files: {} },
      {},
      false,
      { network: false, proxy: activeProxy },
    );
    expect(gateResult).toEqual({
      hasHttpProxy: false,
      hasHttpsProxy: false,
      hasNodeUseEnvProxy: false,
    });
  });

  it("reports concise sanitized stderr and timeout errors without leaking proxy credentials or env secrets", async () => {
    const root = mkdtempSync(join(tmpdir(), "project-plugin-stderr-"));
    roots.push(root);
    const pkg = {
      manifest: { id: "t", version: "1", env_refs: { API_KEY: "TEST_SECRET_KEY" } },
      files: {},
    };
    vi.stubEnv("ARTEAM_PLUGIN_ENV_ALLOWLIST", "TEST_SECRET_KEY");
    vi.stubEnv("TEST_SECRET_KEY", "super-secret-token-999");

    writeFileSync(
      join(root, "boom.mjs"),
      'console.error("Upstream DNS lookup failed"); process.exit(2);',
    );
    await expect(runScript(root, { script: "boom.mjs" }, pkg, {})).rejects.toThrow(
      "Plugin script failed: Upstream DNS lookup failed",
    );

    writeFileSync(join(root, "slow.mjs"), "setInterval(() => {}, 1000);");
    await expect(runScript(root, { script: "slow.mjs", timeout_ms: 150 }, pkg, {})).rejects.toThrow(
      "Plugin script timed out after 150ms",
    );

    writeFileSync(
      join(root, "leak-env.mjs"),
      'console.error("Failed with " + process.env.API_KEY); process.exit(1);',
    );
    try {
      await runScript(root, { script: "leak-env.mjs" }, pkg, {});
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("super-secret-token-999");
      expect(String(error)).toContain("Plugin script failed");
    }

    writeFileSync(
      join(root, "leak-proxy.mjs"),
      'console.error("Proxy failed at " + process.env.HTTPS_PROXY); process.exit(1);',
    );
    try {
      await runScript(root, { script: "leak-proxy.mjs" }, pkg, {}, false, {
        proxy: "http://alice:proxy-pass-secret@127.0.0.1:7890",
      });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("proxy-pass-secret");
      expect(String(error)).not.toContain("alice:proxy-pass-secret");
      expect(String(error)).toContain("Plugin script failed");
    }
  });

  it("requires SHA-256 approval when web_app allow_origins changes and allows concurrent web_app actions", async () => {
    const { root, scope, plugins, apply, decide } = sample();
    const initial = await apply();
    await decide(initial, "approve");

    const manifestPath = join(root, ".agent-team", "plugin.toml");
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, "utf8").replace(
        'actions = ["set-count"]',
        'actions = ["set-count"]\nallow_origins = ["https://api.example.test"]',
      ),
    );
    const approval = await apply();
    expect(approval.reasons).toContain("Web app external network origins (allow_origins) changed");
    expect(
      approval.files.some((f) => f.path === "plugin.toml" && f.diff?.includes("allow_origins")),
    ).toBe(true);
    await decide(approval, "approve");

    const { widget } = pluginViewResult.parse(
      await plugins.request(scope, {
        op: "render",
        view: { viewId: "dashboard", mode: "launcher" },
        workspaceId: "dash",
      }),
    );
    expect(widget.ui.kind === "web_app" && widget.ui.allowOrigins).toEqual([
      "https://api.example.test",
    ]);

    // Concurrent calls sent against the same initial revision both succeed on web_app.
    const [r1, r2] = await Promise.all([
      plugins.request(scope, {
        op: "action",
        widget,
        request: {
          type: "widget_action",
          workspaceId: "dash",
          widgetId: widget.id,
          revision: 0,
          actionId: crypto.randomUUID(),
          nodeId: "set-count",
          value: { step: 1 },
          confirmed: true,
        },
      }),
      plugins.request(scope, {
        op: "action",
        widget,
        request: {
          type: "widget_action",
          workspaceId: "dash",
          widgetId: widget.id,
          revision: 0,
          actionId: crypto.randomUUID(),
          nodeId: "set-count",
          value: { step: 2 },
          confirmed: true,
        },
      }),
    ]);
    expect(webAppActionResult.parse(r1).data).toEqual({ count: 1 });
    expect(webAppActionResult.parse(r2).data).toEqual({ count: 2 });
  });

  it("enforces allow_origins, header allowlist, SSRF DNS checks, redirects, proxy and size limits in webAppFetch", async () => {
    const { certPem, keyPem } = generateTestCert();
    const upstream = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      if (req.url === "/quote") {
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": "session=hidden-cookie",
          "x-custom": "ok",
        });
        res.end(JSON.stringify({ ticker: "NVDA", price: 142.5, header: req.headers["x-client"] }));
      } else if (req.url === "/binary") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.from([0, 1, 2, 255]));
      } else if (req.url === "/redirect-same") {
        res.writeHead(302, { location: "/quote" });
        res.end();
      } else if (req.url === "/redirect-cross") {
        res.writeHead(302, { location: "https://evil.example.org/steal" });
        res.end();
      } else if (req.url === "/huge") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("x".repeat(600 * 1024));
      } else if (req.url === "/slow") {
        // Never responds.
      } else {
        res.writeHead(404).end("not found");
      }
    });
    const upstreamPort = await listenServer(upstream);
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          upstream.closeAllConnections();
          upstream.close(() => r());
        }),
    );

    // Local HTTP CONNECT proxy routing api.example.test:443 -> 127.0.0.1:upstreamPort
    const connectTargets: string[] = [];
    const proxySockets = new Set<Duplex>();
    const connectProxy = http.createServer((_req, res) => res.writeHead(405).end());
    connectProxy.on("connect", (req, clientSocket, head) => {
      connectTargets.push(req.url ?? "");
      proxySockets.add(clientSocket);
      clientSocket.on("close", () => proxySockets.delete(clientSocket));
      const serverSocket = net.connect(upstreamPort, "127.0.0.1", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) serverSocket.write(head);
        serverSocket.pipe(clientSocket);
        clientSocket.pipe(serverSocket);
      });
      proxySockets.add(serverSocket);
      serverSocket.on("close", () => proxySockets.delete(serverSocket));
      serverSocket.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => serverSocket.destroy());
    });
    const proxyPort = await listenServer(connectProxy);
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          for (const s of proxySockets) s.destroy();
          proxySockets.clear();
          connectProxy.closeAllConnections();
          connectProxy.close(() => r());
        }),
    );

    const view = {
      kind: "web_app" as const,
      id: "market",
      title: "Market",
      entry: "widgets/market/index.html",
      allow_origins: ["https://api.example.test"],
    };
    const publicLookup = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    const proxyUrl = `http://user:proxy-secret-xyz@127.0.0.1:${proxyPort}`;

    // 1. Disallowed origin / scheme / header
    await expect(
      webAppFetch({ ...view, allow_origins: [] }, { url: "https://api.example.test/quote" }),
    ).rejects.toThrow("not enabled");
    await expect(
      webAppFetch(view, { url: "https://other.example.test/quote" }, { lookup: publicLookup }),
    ).rejects.toThrow("not in allow_origins");
    await expect(
      webAppFetch(view, { url: "http://api.example.test/quote" }, { lookup: publicLookup }),
    ).rejects.toThrow("https://");
    for (const badHeader of ["Cookie", "Authorization", "Host", "X-Forwarded-For"]) {
      await expect(
        webAppFetch(
          view,
          { url: "https://api.example.test/quote", headers: { [badHeader]: "x" } },
          { lookup: publicLookup },
        ),
      ).rejects.toThrow("not allowed");
    }

    // 2. SSRF DNS blocking (even with proxy configured)
    for (const privateIp of [
      "127.0.0.1",
      "10.0.0.5",
      "169.254.169.254",
      "192.168.1.10",
      "::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      await expect(
        webAppFetch(
          view,
          { url: "https://api.example.test/quote" },
          {
            proxy: proxyUrl,
            lookup: () =>
              Promise.resolve([{ address: privateIp, family: privateIp.includes(":") ? 6 : 4 }]),
          },
        ),
      ).rejects.toThrow("Blocked private or reserved network address");
    }

    // 3. Successful HTTPS request through CONNECT proxy + stripped Set-Cookie
    const quote = await webAppFetch(
      view,
      { url: "https://api.example.test/quote", headers: { "X-Client": "yoke" } },
      { proxy: proxyUrl, lookup: publicLookup, ca: certPem },
    );
    expect(connectTargets).toContain("api.example.test:443");
    expect(quote.ok).toBe(true);
    expect(quote.status).toBe(200);
    expect(quote.encoding).toBe("utf8");
    expect(quote.headers["set-cookie"]).toBeUndefined();
    expect(quote.headers["x-custom"]).toBe("ok");
    expect(JSON.parse(quote.body)).toEqual({ ticker: "NVDA", price: 142.5, header: "yoke" });

    // 4. Binary response returned as base64
    const bin = await webAppFetch(
      view,
      { url: "https://api.example.test/binary" },
      { proxy: proxyUrl, lookup: publicLookup, ca: certPem },
    );
    expect(bin.encoding).toBe("base64");
    expect(Buffer.from(bin.body, "base64")).toEqual(Buffer.from([0, 1, 2, 255]));

    // 5. Same-origin redirect succeeds; cross-origin redirect is blocked
    const sameRedir = await webAppFetch(
      view,
      { url: "https://api.example.test/redirect-same" },
      { proxy: proxyUrl, lookup: publicLookup, ca: certPem },
    );
    expect(sameRedir.url).toBe("https://api.example.test/quote");
    await expect(
      webAppFetch(
        view,
        { url: "https://api.example.test/redirect-cross" },
        { proxy: proxyUrl, lookup: publicLookup, ca: certPem },
      ),
    ).rejects.toThrow("not in allow_origins");

    // 6. Response size limit & timeout
    await expect(
      webAppFetch(
        view,
        { url: "https://api.example.test/huge" },
        { proxy: proxyUrl, lookup: publicLookup, ca: certPem },
      ),
    ).rejects.toThrow("512 KiB");
    await expect(
      webAppFetch(
        view,
        { url: "https://api.example.test/slow" },
        { proxy: proxyUrl, lookup: publicLookup, ca: certPem, timeoutMs: 250 },
      ),
    ).rejects.toThrow("timed out");
  });
});
