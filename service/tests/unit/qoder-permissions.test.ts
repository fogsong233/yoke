import { afterEach, expect, it, vi } from "vitest";
import { query, startDaemon } from "@qodercn-ai/qodercn-agent-sdk";
import { QoderSession } from "../../src/node/session/qoder";

vi.mock("@qodercn-ai/qodercn-agent-sdk", () => ({
  qodercliAuth: () => ({}),
  startDaemon: vi.fn(() => Promise.resolve({ stop: vi.fn() })),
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
