import type { NamedQuotaWindow, QuotaEntry } from "yoke-wire/protocol/device";
import { z } from "zod";
import { spawn } from "child_process";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";
import type { AccountConfig } from "yoke-wire/config";
import { readQoderUsage } from "./session/qoder";
import { readCodexRateLimits } from "./session/codex";
import { agyBinary } from "./platform/executables";
import type { RateLimitSnapshot } from "yoke-wire/protocol/session";

// The quota probe is a real (1-token) API request per account; only made
// while someone is looking, and at most this often.
const QUOTA_INTERVAL_MS = 5 * 60_000;
// agy's is a process of its own (`agy usage --json`, no model call, ~6 s):
// only while agy agents exist, and less often.
const AGY_INTERVAL_MS = 10 * 60_000;
const AGY_TIMEOUT_MS = 60_000;

const optionalName = z.string().min(1).optional().catch(undefined);
const agyBucket = z.object({
  id: optionalName,
  name: optionalName,
  window: optionalName,
  remaining_fraction: z.number(),
  reset_time: optionalName,
});
const agyGroup = z.object({
  id: optionalName,
  name: optionalName,
  primary: z.boolean().optional().catch(undefined),
  models: z.array(z.string().min(1)).optional().catch(undefined),
  buckets: z.array(z.unknown()),
});
const agyUsage = z.object({
  command: z.object({ data: z.object({ groups: z.array(z.unknown()) }) }),
});

function quotaWindow(
  remaining: number,
  resetsAt?: string,
  metadata: Pick<NamedQuotaWindow, "id" | "name" | "period"> = {},
): NamedQuotaWindow {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt);
  return {
    ...metadata,
    utilization: Math.max(0, Math.min(1, 1 - remaining)),
    ...(Number.isFinite(at) && { resetsAt: Math.round(at / 1000) }),
  };
}

function agyPool(
  label: string,
  fetchedAt: number,
  windows: NamedQuotaWindow[],
  metadata: Pick<QuotaEntry, "id" | "models" | "primary"> = {},
): QuotaEntry {
  // Preserve the old fields for consumers that only know about these two windows.
  const legacy = (matches: (window: NamedQuotaWindow) => boolean) => {
    const window = windows.find(matches);
    return window
      ? {
          utilization: window.utilization,
          ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
        }
      : null;
  };
  return {
    ...metadata,
    label,
    source: "agy",
    fiveHour: legacy(({ period, name }) => period === "5h" || /^Five Hour\b/i.test(name ?? "")),
    sevenDay: legacy(
      ({ period, name }) => period === "weekly" || period === "7d" || /^Weekly\b/i.test(name ?? ""),
    ),
    windows,
    fetchedAt,
  };
}

function parseAgyQuotaJson(stdout: string, now: number): QuotaEntry[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const usage = agyUsage.safeParse(raw);
  if (!usage.success) return null;
  return usage.data.command.data.groups.flatMap((raw) => {
    const group = agyGroup.safeParse(raw);
    if (!group.success) return [];
    const { id, name, primary, models, buckets } = group.data;
    const label = name ?? id;
    if (!label) return [];
    const windows = buckets.flatMap((raw) => {
      const bucket = agyBucket.safeParse(raw);
      if (!bucket.success) return [];
      const { id, name, window: period, remaining_fraction, reset_time } = bucket.data;
      return [quotaWindow(remaining_fraction, reset_time, { id, name, period })];
    });
    return [agyPool(label, now, windows, { id, models, primary })];
  });
}

// Parses `agy usage --json` or legacy tab-separated usage windows.
export function parseAgyQuota(stdout: string, now = Date.now()): QuotaEntry[] {
  const fromJson = parseAgyQuotaJson(stdout, now);
  if (fromJson !== null) return fromJson;
  const pools = new Map<string, NamedQuotaWindow[]>();
  for (const line of stdout.split("\n")) {
    const [pool, name, remaining, reset] = line.trim().split("\t");
    const pct = /^(\d+(?:\.\d+)?)%$/.exec(remaining ?? "")?.[1];
    if (!pool || !name || pct === undefined) continue;
    const windows = pools.get(pool) ?? [];
    windows.push(quotaWindow(Number(pct) / 100, reset, { name }));
    pools.set(pool, windows);
  }
  return Array.from(pools, ([label, windows]) => agyPool(label, now, windows));
}

// One `agy usage --json` in an empty folder of its own.
export function readAgyQuota(launch?: DriverLaunchOptions): Promise<QuotaEntry[] | null> {
  // A test that forgot its stand-in would run the real agy.
  if (process.env.VITEST) return Promise.resolve(null);
  let dir: string;
  let bin: string;
  try {
    bin = launch?.executable ?? agyBinary();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoke-agy-quota-"));
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const child = spawn(bin, ["usage", "--json", ...(launch?.args ?? [])], {
      cwd: dir,
      env: launch && proxyEnv(launch.proxy, { ...process.env, ...launch.runtimeEnv }),
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    let settled = false;
    // Killed at the deadline, and given up on even if a child of agy's
    // still holds its output open.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(null);
    }, AGY_TIMEOUT_MS);
    const done = (entries: QuotaEntry[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fs.rm(dir, { recursive: true, force: true }, () => {});
      resolve(entries);
    };
    child.on("error", () => done(null));
    child.on("close", (code) => {
      if (code !== 0) {
        done(null);
        return;
      }
      try {
        const json = parseAgyQuotaJson(out, Date.now());
        if (json !== null) {
          done(json);
          return;
        }
        const legacy = parseAgyQuota(out);
        done(legacy.length ? legacy : null);
      } catch {
        done(null);
      }
    });
  });
}

async function readQoderQuota(launch?: DriverLaunchOptions): Promise<QuotaEntry[] | null> {
  const info = await readQoderUsage(launch);
  const { remaining, total } = info?.userQuota ?? {};
  if (
    remaining == null ||
    total == null ||
    !Number.isFinite(remaining) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    remaining < 0 ||
    remaining > total
  )
    return null;
  return [
    {
      label: "Qoder CN",
      source: "qoder",
      fiveHour: null,
      sevenDay: null,
      credits: {
        remaining,
        total,
        resetsAt: info?.expiresAt ? Math.floor(info.expiresAt / 1000) : undefined,
      },
      fetchedAt: Date.now(),
    },
  ];
}

class AgentQuota {
  entries: QuotaEntry[] = [];
  private readAt: number | null = null;
  private reading = false;
  constructor(
    private active: () => boolean,
    private read: () => Promise<QuotaEntry[] | null>,
    private interval: number,
  ) {}
  refreshIfStale() {
    if (!this.active()) {
      this.entries = [];
      this.readAt = null;
      return;
    }
    if (this.reading || (this.readAt !== null && Date.now() - this.readAt < this.interval)) return;
    this.reading = true;
    this.readAt = Date.now();
    void this.read()
      .then((entries) => {
        if (entries && this.active() && this.readAt !== null) this.entries = entries;
      })
      .catch(() => {})
      .finally(() => {
        this.reading = false;
      });
  }
}

export class QuotaMonitor {
  private claude: QuotaEntry[] = [];
  private codex: QuotaEntry | null = null;
  private agy: AgentQuota;
  private qoder: AgentQuota;
  private refreshedAt = 0;
  constructor(
    private accounts: () => Record<string, AccountConfig>,
    private codexHome: string | (() => string | undefined) = process.env.CODEX_HOME ??
      path.join(os.homedir(), ".codex"),
    agyAgents: () => boolean = () => false,
    agyRead?: () => Promise<QuotaEntry[] | null>,
    qoderAgents: () => boolean = () => false,
    private proxy?: () => string | false | undefined,
    private harness?: HarnessRuntime,
  ) {
    this.agy = new AgentQuota(
      agyAgents,
      agyRead ??
        (() => {
          const launch = harness?.launch("agy");
          return harness && !launch ? Promise.resolve(null) : readAgyQuota(launch);
        }),
      AGY_INTERVAL_MS,
    );
    this.qoder = new AgentQuota(
      qoderAgents,
      () => {
        const launch = harness?.launch("qoder");
        return harness && !launch ? Promise.resolve(null) : readQoderQuota(launch);
      },
      QUOTA_INTERVAL_MS,
    );
  }

  private resolveCodexHome(): string {
    const configured = typeof this.codexHome === "function" ? this.codexHome() : this.codexHome;
    return configured || process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  }

  get entries(): QuotaEntry[] {
    return [
      ...this.claude,
      ...(this.codex ? [this.codex] : []),
      ...this.agy.entries,
      ...this.qoder.entries,
    ];
  }

  noteCodex(limits: RateLimitSnapshot): void {
    const entry: QuotaEntry = {
      label: "Codex",
      source: "codex",
      fiveHour: null,
      sevenDay: null,
      fetchedAt: Date.now(),
    };
    for (const w of [limits.primary, limits.secondary]) {
      if (!w?.resetsAt) continue;
      const window = { utilization: w.usedPercent / 100, resetsAt: w.resetsAt };
      if ((w.windowDurationMins ?? 0) <= 24 * 60) entry.fiveHour = window;
      else entry.sevenDay = window;
    }
    this.codex = entry;
  }

  refreshIfStale(): void {
    this.agy.refreshIfStale();
    this.qoder.refreshIfStale();
    if (Date.now() - this.refreshedAt < QUOTA_INTERVAL_MS) return;
    this.refresh();
  }

  // The accounts changed: the next check refreshes.
  invalidate(): void {
    this.refreshedAt = 0;
  }

  private refresh(): void {
    this.refreshedAt = Date.now();
    // A read costs no quota; sessions' updates spare even that.
    const fresh = this.codex && Date.now() - this.codex.fetchedAt < QUOTA_INTERVAL_MS;
    const codexHome =
      this.harness?.configuredEnvironment("codex")?.CODEX_HOME ?? this.resolveCodexHome();
    if (!fresh && fs.existsSync(path.join(codexHome, "auth.json"))) {
      const launch = this.harness?.launch("codex");
      if (!this.harness || launch) {
        const before = this.codex;
        // A session's update while the read ran is the newer one.
        void readCodexRateLimits({ ...process.env, CODEX_HOME: codexHome }, launch).then(
          (limits) => {
            if (limits && this.codex === before) this.noteCodex(limits);
          },
        );
      }
    }
    if (this.harness?.enabled("claude") === false) return;
    const sources: Array<{ label: string; token: string }> = [];

    const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
    try {
      const creds = JSON.parse(fs.readFileSync(credPath, "utf-8")) as {
        claudeAiOauth?: { accessToken?: string };
      } | null;
      const token = creds?.claudeAiOauth?.accessToken;
      if (token) sources.push({ label: "local", token });
    } catch {}

    for (const [name, acc] of Object.entries(this.accounts())) {
      if (acc.oauth_token) sources.push({ label: name, token: acc.oauth_token });
    }
    if (sources.length === 0) return;

    const body = JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    });

    const results: QuotaEntry[] = [];
    let done = 0;
    for (const src of sources) {
      // A timeout fires both 'timeout' and the 'error' from destroy().
      let reported = false;
      this.fetchForToken(src.token, body, (entry) => {
        if (reported) return;
        reported = true;
        if (entry) results.push({ ...entry, label: src.label, source: "claude" });
        if (++done === sources.length) {
          results.sort((a, b) => a.label.localeCompare(b.label));
          this.claude = results;
        }
      });
    }
  }

  private fetchForToken(token: string, body: string, cb: (entry: QuotaEntry | null) => void): void {
    const apiHeaders = {
      "x-api-key": token,
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
    };

    const handleResponse = (res: http.IncomingMessage) => {
      res.resume();
      const h5 = res.headers["anthropic-ratelimit-unified-5h-utilization"];
      const h5reset = res.headers["anthropic-ratelimit-unified-5h-reset"];
      const d7 = res.headers["anthropic-ratelimit-unified-7d-utilization"];
      const d7reset = res.headers["anthropic-ratelimit-unified-7d-reset"];

      cb({
        label: "",
        fiveHour: h5 ? { utilization: parseFloat(h5 as string), resetsAt: Number(h5reset) } : null,
        sevenDay: d7 ? { utilization: parseFloat(d7 as string), resetsAt: Number(d7reset) } : null,
        fetchedAt: Date.now(),
      });
    };

    const configuredProxy = this.proxy?.();
    const proxy =
      configuredProxy === false
        ? undefined
        : configuredProxy ||
          process.env.https_proxy ||
          process.env.HTTPS_PROXY ||
          process.env.http_proxy ||
          process.env.HTTP_PROXY;

    if (proxy) {
      try {
        const proxyUrl = new URL(proxy);
        const headers: Record<string, string> = {};
        if (proxyUrl.username || proxyUrl.password) {
          const user = decodeURIComponent(proxyUrl.username);
          const pass = decodeURIComponent(proxyUrl.password);
          headers["Proxy-Authorization"] =
            `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
        }
        const proxyReq = http.request({
          hostname: proxyUrl.hostname,
          port: proxyUrl.port || (proxyUrl.protocol === "https:" ? 443 : 80),
          method: "CONNECT",
          path: "api.anthropic.com:443",
          headers,
          timeout: 10000,
        });
        proxyReq.on("connect", (_res, socket) => {
          const req = https.request(
            {
              hostname: "api.anthropic.com",
              path: "/v1/messages",
              method: "POST",
              headers: apiHeaders,
              socket,
              agent: false,
            } as https.RequestOptions,
            handleResponse,
          );
          req.on("error", () => cb(null));
          req.write(body);
          req.end();
        });
        proxyReq.on("error", () => cb(null));
        proxyReq.on("timeout", () => {
          proxyReq.destroy();
          cb(null);
        });
        proxyReq.end();
      } catch {
        cb(null);
      }
    } else {
      const req = https.request(
        "https://api.anthropic.com/v1/messages",
        { method: "POST", headers: apiHeaders, timeout: 10000 },
        handleResponse,
      );
      req.on("error", () => cb(null));
      req.on("timeout", () => {
        req.destroy();
        cb(null);
      });
      req.write(body);
      req.end();
    }
  }
}
import { proxyEnv, type DriverLaunchOptions, type HarnessRuntime } from "avionics";
