import { afterEach, expect, it, vi } from "vitest";
import { query, startDaemon } from "@qodercn-ai/qodercn-agent-sdk";
import { QoderSession, readQoderUsage } from "../src/drivers/qoder/session";

vi.mock("@qodercn-ai/qodercn-agent-sdk", () => ({
  qodercliAuth: () => ({}),
  startDaemon: vi.fn(() =>
    Promise.resolve({
      state: "ready",
      stop: vi.fn(() => Promise.resolve()),
      getUsageInfo: vi.fn(() => Promise.resolve({ userQuota: { remaining: 3, total: 5 } })),
    }),
  ),
  query: vi.fn(() => Object.assign([], { close: vi.fn() })),
  tool: vi.fn(),
  createSdkMcpServer: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each(["http://127.0.0.1:7897", undefined])(
  "passes the HTTPS proxy and its exclusions to WebFetch when configured (%s)",
  async (proxy) => {
    expect(vi.isMockFunction(startDaemon)).toBe(true);
    vi.stubEnv("VITEST", undefined);
    vi.stubEnv("https_proxy", undefined);
    vi.stubEnv("no_proxy", undefined);
    vi.stubEnv("HTTPS_PROXY", proxy);
    vi.stubEnv("NO_PROXY", "localhost,127.0.0.1");
    const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
    await session.send("Fetch a page");
    expect(startDaemon).toHaveBeenCalledOnce();
    const options = vi.mocked(startDaemon).mock.calls[0][0];
    expect(options.proxy).toBe(proxy);
    expect(options.noProxy).toBe(proxy ? "localhost,127.0.0.1" : undefined);
  },
);

it("keeps the inherited proxy environment when an older daemon cannot accept a bypass list", async () => {
  vi.stubEnv("VITEST", undefined);
  vi.stubEnv("https_proxy", "http://127.0.0.1:7897");
  vi.stubEnv("no_proxy", "localhost");
  vi.mocked(startDaemon).mockRejectedValueOnce(
    new Error("daemon is missing required capability: daemon_proxy_bypass_v1"),
  );
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  await session.send("Fetch a page");
  expect(startDaemon).toHaveBeenCalledTimes(2);
  const [first, fallback] = vi.mocked(startDaemon).mock.calls.map(([options]) => options);
  expect(first).toMatchObject({ proxy: "http://127.0.0.1:7897", noProxy: "localhost" });
  expect(fallback).not.toHaveProperty("proxy");
  expect(fallback).not.toHaveProperty("noProxy");
  expect(query).toHaveBeenCalledOnce();
});

it.each([null, "existing"])(
  "runs tools without an interactive approval surface (resume %s)",
  async (id) => {
    expect(vi.isMockFunction(startDaemon)).toBe(true);
    vi.stubEnv("VITEST", undefined);
    vi.stubEnv("MSYS2_PATH_TYPE", undefined);
    const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
    session.sessionId = id;
    await session.send("Edit probe.txt");
    if (process.platform === "win32") {
      expect(vi.mocked(startDaemon).mock.calls[0]?.[0].env).toMatchObject({
        MSYS2_PATH_TYPE: "inherit",
        PATH: process.env.PATH,
      });
    } else {
      expect(vi.mocked(startDaemon).mock.calls[0]?.[0].env).toBeUndefined();
    }
    expect(vi.mocked(query).mock.calls[0]?.[0]).toMatchObject({
      prompt: "Edit probe.txt",
      options: {
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        resume: id ?? undefined,
        cwd: process.cwd(),
      },
    });
  },
);

it("keeps one daemon across turns and usage reads until the session stops it", async () => {
  vi.stubEnv("VITEST", undefined);
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  await session.send("First");
  await session.send("Second");
  await expect(session.getUsageInfo()).resolves.toMatchObject({ credits_remaining: 3 });
  expect(startDaemon).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalledTimes(2);
  const daemon = (await vi.mocked(startDaemon).mock.results[0]?.value) as {
    stop: ReturnType<typeof vi.fn>;
  };
  expect(vi.mocked(query).mock.calls.map(([call]) => call.options?.daemon)).toEqual([
    daemon,
    daemon,
  ]);
  expect(daemon.stop).not.toHaveBeenCalled();
  await session.stopped();
  expect(daemon.stop).toHaveBeenCalledOnce();
  await session.send("After restart");
  expect(startDaemon).toHaveBeenCalledTimes(2);
});

it("stops the warm daemon on abort but keeps it through an interrupt", async () => {
  vi.stubEnv("VITEST", undefined);
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  await session.send("First");
  const daemon = (await vi.mocked(startDaemon).mock.results[0]?.value) as {
    stop: ReturnType<typeof vi.fn>;
  };
  await session.interrupt();
  expect(daemon.stop).not.toHaveBeenCalled();
  session.abort();
  await vi.waitFor(() => expect(daemon.stop).toHaveBeenCalledOnce());
});

it("gives up on a usage read that never answers and still stops its daemon", async () => {
  vi.stubEnv("VITEST", undefined);
  const stop = vi.fn(() => Promise.resolve());
  vi.mocked(startDaemon).mockResolvedValueOnce({
    state: "ready",
    stop,
    getUsageInfo: () => new Promise(() => {}),
  } as unknown as Awaited<ReturnType<typeof startDaemon>>);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const reading = expect(readQoderUsage()).rejects.toThrow("did not report usage in time");
    await vi.advanceTimersByTimeAsync(30_000);
    await reading;
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps restricted panel tools on the parent and respects an explicit shell path policy", async () => {
  expect(vi.isMockFunction(startDaemon)).toBe(true);
  vi.stubEnv("VITEST", undefined);
  vi.stubEnv("MSYS2_PATH_TYPE", "strict");
  const session = new QoderSession({ cwd: process.cwd(), backend: "qoder", model: "qoder/auto" });
  session.setPanelTools({
    instructions: "",
    tools: [
      {
        name: "report_progress",
        description: "Report to lead",
        shape: {},
        handler: () => Promise.resolve("ok"),
        subagentRefusal: "Only the parent may report",
      },
    ],
  });
  await session.send("Report progress");
  expect(vi.mocked(startDaemon).mock.calls[0]?.[0].env).toBeUndefined();
  expect(vi.mocked(query).mock.calls[0]?.[0].options).toMatchObject({
    permissionMode: "bypassPermissions",
    allowedTools: ["mcp__panel__report_progress"],
    disallowedTools: ["Agent"],
  });
});

it("passes unprefixed model id and empty tools in probeMode, and awaits daemon stop across abort()", async () => {
  vi.stubEnv("VITEST", undefined);
  let releaseStop!: () => void;
  let stopFinished = false;
  let stopStarted!: () => void;
  const stopStartedPromise = new Promise<void>((res) => {
    stopStarted = res;
  });
  vi.mocked(startDaemon).mockResolvedValueOnce({
    state: "ready",
    stop: vi.fn(() => {
      stopStarted();
      return new Promise<void>((res) => {
        releaseStop = () => {
          stopFinished = true;
          res();
        };
      });
    }),
    getUsageInfo: vi.fn(() => Promise.resolve({ userQuota: { remaining: 3, total: 5 } })),
  } as unknown as Awaited<ReturnType<typeof startDaemon>>);
  const session = new QoderSession({
    cwd: process.cwd(),
    backend: "qoder",
    model: "qmodel_latest",
    probeMode: true,
  });
  await session.send("hi");
  expect(vi.mocked(query).mock.calls[0]?.[0].options).toMatchObject({
    model: "qmodel_latest",
    allowedTools: [],
  });
  session.abort();
  const stopPromise = session.stopped();
  await stopStartedPromise;
  expect(stopFinished).toBe(false);
  releaseStop();
  await stopPromise;
  expect(stopFinished).toBe(true);
});
