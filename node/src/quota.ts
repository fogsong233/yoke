import type { QuotaEntry } from "yoke-wire/protocol/device";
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

// agy's pools by the name `agy usage` gives them, Gemini first.
const AGY_POOLS: Array<[string, string]> = [
  ["Gemini Models", "Gemini"],
  ["Claude and GPT models", "agy Claude/GPT"],
];

interface AgyUsageJson {
  command?: {
    data?: {
      groups?: Array<{
        name?: string;
        buckets?: Array<{
          name?: string;
          window?: string;
          remaining_fraction?: number;
          reset_time?: string;
        }>;
      }>;
    };
  };
}

function parseAgyQuotaJson(stdout: string, now: number): QuotaEntry[] | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const groups = (parsed as AgyUsageJson).command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const pools = new Map<string, QuotaEntry>();
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const label = AGY_POOLS.find(([name]) => name === group.name)?.[1];
    if (!label || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== "object") continue;
      if (
        typeof bucket.remaining_fraction !== "number" ||
        Number.isNaN(bucket.remaining_fraction)
      ) {
        continue;
      }
      if (typeof bucket.reset_time !== "string") continue;
      const at = Date.parse(bucket.reset_time);
      if (Number.isNaN(at)) continue;
      const entry = pools.get(label) ?? {
        label,
        source: "agy" as const,
        fiveHour: null,
        sevenDay: null,
        fetchedAt: now,
      };
      const value = {
        utilization: Math.max(0, Math.min(1, 1 - bucket.remaining_fraction)),
        resetsAt: Math.round(at / 1000),
      };
      const name = typeof bucket.name === "string" ? bucket.name : "";
      if (bucket.window === "weekly" || /^Weekly/i.test(name)) entry.sevenDay = value;
      else if (bucket.window === "5h" || /^Five Hour/i.test(name)) entry.fiveHour = value;
      else continue;
      pools.set(label, entry);
    }
  }
  return AGY_POOLS.flatMap(([, label]) => pools.get(label) ?? []);
}

// Parses `agy usage --json` (agy 1.5.22+) or legacy `agy -p /quota` tab lines:
// "<pool>\t<Weekly|Five Hour> Limit Remaining\t<n>%\t<reset, ISO 8601>".
export function parseAgyQuota(stdout: string, now = Date.now()): QuotaEntry[] {
  const fromJson = parseAgyQuotaJson(stdout, now);
  if (fromJson !== null) return fromJson;
  const pools = new Map<string, QuotaEntry>();
  for (const line of stdout.split("\n")) {
    const [pool, window, remaining, reset] = line.trim().split("\t");
    const pct = /^(\d+(?:\.\d+)?)%$/.exec(remaining ?? "")?.[1];
    const at = Date.parse(reset ?? "");
    const label = AGY_POOLS.find(([name]) => name === pool)?.[1];
    if (!label || pct === undefined || Number.isNaN(at)) continue;
    const entry = pools.get(label) ?? {
      label,
      source: "agy" as const,
      fiveHour: null,
      sevenDay: null,
      fetchedAt: now,
    };
    const value = { utilization: 1 - Number(pct) / 100, resetsAt: Math.round(at / 1000) };
    if (/^Weekly/i.test(window)) entry.sevenDay = value;
    else if (/^Five Hour/i.test(window)) entry.fiveHour = value;
    else continue;
    pools.set(label, entry);
  }
  return AGY_POOLS.flatMap(([, label]) => pools.get(label) ?? []);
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
