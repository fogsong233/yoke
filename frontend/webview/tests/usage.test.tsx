import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useServer, type HostInfo, type QuotaEntry, type Workspace } from "../src/state/useServer";
import { UsageClient, type UsageRequest } from "../src/state/usage-client";
import { orderedLimits, quotaSelection, type UsageProps } from "../src/usage/quota";
import { UsagePanel, UsageIcon } from "../src/usage/UsagePanel";
import { DeviceIcon, DeviceLoad } from "../src/usage/DeviceLoad";
import { mockOutbox } from "./ack-store";
import { FakeSocket } from "./fakeSocket";

const fetchedAt = 1_800_000_000_000;
const resetsAt = fetchedAt / 1000 + 7200;
const codex: QuotaEntry = {
  source: "codex",
  label: "Codex",
  fetchedAt,
  fiveHour: { utilization: 0.8, resetsAt },
  sevenDay: { utilization: 0.41, resetsAt },
};
const claude: QuotaEntry = {
  label: "studio",
  fetchedAt,
  fiveHour: { utilization: 0.95, resetsAt },
  sevenDay: null,
};
const qoder: QuotaEntry = {
  source: "qoder",
  label: "Qoder CN",
  fetchedAt,
  credits: { total: 600, remaining: 33 },
  fiveHour: null,
  sevenDay: null,
};
const metrics = { cpuUsage: 23, memTotal: 8 * 1024 ** 3, memUsed: 2 * 1024 ** 3 };
const local: HostInfo = { id: "local", label: "Studio", type: "local", connected: true };
const remote: HostInfo = {
  id: "forge",
  label: "Forge",
  type: "remote",
  connected: true,
  quota: [qoder],
  metrics: { ...metrics, cpuUsage: 45 },
  accounts: ["work"],
  defaultAccount: "work",
};
const props: UsageProps = {
  server: {
    connected: true,
    accounts: ["studio"],
    defaultAccount: "studio",
    setDefaultAccount: () => true,
    systemStatus: { quota: [codex, claude, qoder] },
    usageClient: new UsageClient(),
  },
  session: {
    device: local,
    deviceName: local.label,
    missingDevice: false,
    activeWs: undefined,
    member: undefined,
    deviceModels: [],
  },
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("orders real quota windows by utilization, bounds outliers and discards invalid samples", () => {
  const ranked = orderedLimits([
    codex,
    claude,
    qoder,
    { ...qoder, credits: { total: 0, remaining: 0 } },
    { ...qoder, credits: { total: 1, remaining: 2 } },
    {
      ...codex,
      fiveHour: { utilization: NaN, resetsAt },
      sevenDay: { utilization: 1.2, resetsAt },
    },
  ]);
  expect(ranked.map(({ period, utilization }) => [period, utilization])).toEqual([
    ["7d", 1],
    ["5h", 0.95],
    ["Credits", 0.945],
    ["5h", 0.8],
    ["7d", 0.41],
  ]);
});

it("shows all model pools and drives the gauge from the current conversation's pool", () => {
  const agent = {
    id: "a",
    name: "A",
    avatar: "",
    color: "",
    isDefault: true,
    model: "agy/gemini-4-carbon",
  };
  const quota: QuotaEntry[] = [
    { ...claude, source: "agy", label: "Gemini Models", fiveHour: { utilization: 0.15, resetsAt } },
    {
      ...claude,
      source: "agy",
      label: "Claude and GPT models",
      windows: [
        { id: "weekly", name: "Weekly", utilization: 0 },
        { id: "daily", name: "Daily", utilization: 0.95 },
      ],
    },
  ];
  const session = {
    ...props.session,
    device: { ...local, quota },
    deviceModels: [{ id: agent.model, label: "Gemini", backend: "agy" as const }],
  };
  const view = (targetAgent: typeof agent) => (
    <>
      <UsagePanel {...props} session={session} targetAgent={targetAgent} />
      <UsageIcon {...props} session={session} targetAgent={targetAgent} />
    </>
  );
  const { rerender } = render(view(agent));
  const pools = () => screen.getAllByRole("group");
  expect(pools()[0].getAttribute("aria-label")).toContain("Gemini");
  expect(within(pools()[0]).getByText("Current pool")).toBeTruthy();
  expect(screen.getAllByRole("meter").map((meter) => meter.textContent)).toEqual([
    "15% used",
    "95% used",
    "0% used",
  ]);
  expect(
    screen.getByRole("img").querySelector("[pathLength]")?.getAttribute("stroke-dasharray"),
  ).toBe("15 100");
  expect(screen.queryByRole("combobox", { name: "Quota account" })).toBeNull();

  for (const name of ["agy/claude-sonnet", "agy/gpt-future"]) {
    rerender(view({ ...agent, model: name }));
    expect(pools()[0].getAttribute("aria-label")).toContain("Claude and GPT models");
    expect(within(pools()[0]).getByText("Current pool")).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("data-tone")).toBe("critical");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("95%");
  }
  rerender(view({ ...agent, model: "agy/unknown" }));
  expect(within(pools()[0]).getByText("Estimated pool match")).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Estimated pool match");
});

it("prefers explicit model mappings and falls back to the declared primary pool", () => {
  const targetAgent = {
    id: "a",
    name: "A",
    avatar: "",
    color: "",
    isDefault: true,
    model: "agy/nova",
  };
  const primary: QuotaEntry = { ...codex, source: "agy", label: "Primary", primary: true };
  const pools: QuotaEntry[] = [
    { ...claude, source: "agy", label: "Nova" },
    primary,
    { ...codex, source: "agy", label: "Partner", models: ["nova"] },
  ];
  const session = { ...props.session, device: { ...local, quota: pools } };
  expect(quotaSelection({ ...props, session, targetAgent })).toMatchObject({
    current: pools[2],
    inferred: false,
  });
  expect(
    quotaSelection({ ...props, session, targetAgent: { ...targetAgent, model: "agy/unknown" } }),
  ).toMatchObject({ current: primary, inferred: true });
  const emptyPrimary = { ...primary, windows: [] };
  expect(
    quotaSelection({
      ...props,
      session: { ...session, device: { ...local, quota: [emptyPrimary, pools[0], pools[2]] } },
      targetAgent: { ...targetAgent, model: "agy/unknown" },
    }),
  ).toMatchObject({ current: pools[0], currentLimit: { utilization: 0.95 }, inferred: true });
});

it("follows the active account and refreshes all reset times only in the mounted panel", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(fetchedAt);
  const primary = {
    id: "user",
    name: "A",
    model: "claude-opus-5-5",
    isDefault: true,
    avatar: "",
    color: "",
    account: "studio",
  };
  const peer = { ...primary, model: "gpt-6.3-astra", id: "peer", account: undefined };
  const { rerender, unmount } = render(<UsageIcon {...props} targetAgent={primary} />);
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("95%");
  expect(vi.getTimerCount()).toBe(0);
  const panel = (targetAgent: typeof primary | typeof peer) => (
    <>
      <UsageIcon {...props} targetAgent={targetAgent} />
      <UsagePanel {...props} targetAgent={targetAgent} />
    </>
  );
  rerender(panel(primary));
  expect(screen.getByRole("meter", { name: "Claude · studio · 5h" }).dataset.tone).toBe("critical");
  expect(screen.getAllByText("Resets 2h")).toHaveLength(3);
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(screen.getAllByText("Resets 1h59m")).toHaveLength(3);
  expect(screen.getByRole("meter", { name: "Qoder CN · Credits" }).textContent).toContain(
    "33 / 600 left",
  );
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("95%");
  rerender(panel(peer));
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("80%");
  expect(screen.getByRole("meter", { name: "Codex · 5h" }).dataset.tone).toBe("warning");
  expect(screen.getByRole("meter", { name: "Codex · 7d" }).dataset.tone).toBeUndefined();
  expect(screen.getAllByText("Resets 1h59m")).toHaveLength(3);
  rerender(panel({ ...primary, account: "not-present" }));
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Estimated pool match");
  expect(screen.getAllByRole("meter")).toHaveLength(4);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("queries the usage ledger across scopes, periods, metrics, costs, and wires live model fingerprint", async () => {
  const client = new UsageClient();
  const sent: UsageRequest[] = [];
  client.connect((frame) => {
    sent.push(frame);
  });
  const active: Workspace = {
    id: "ws-1",
    name: "Main",
    project: "Yoke",
    hostId: "local",
    cwd: "D:\\projects\\yoke",
    createdAt: 0,
    agents: [
      {
        id: "agent-1",
        name: "Lead",
        avatar: "",
        color: "",
        isDefault: true,
        model: "claude-opus-5-5",
      },
    ],
    projectLink: { role: "lead", projectId: "proj-1" },
    messages: [],
  };
  const makeTotals = (
    input: number | null,
    output: number | null,
    cacheRead: number | null,
    cacheWrite: number | null,
    reasoning: number | null,
    officialApiUsd: number | null,
    unpricedRecords = 0,
  ) => ({
    modelRecords: 1,
    tokens: {
      inputTokens: { known: input, reported: input === null ? 0 : 1 },
      outputTokens: { known: output, reported: output === null ? 0 : 1 },
      cacheReadTokens: { known: cacheRead, reported: cacheRead === null ? 0 : 1 },
      cacheCreationTokens: { known: cacheWrite, reported: cacheWrite === null ? 0 : 1 },
      reasoningTokens: { known: reasoning, reported: reasoning === null ? 0 : 1 },
    },
    cost: {
      officialApiUsd,
      customUsd: null,
      unpricedRecords,
      incompletePriceRecords: 0,
    },
  });
  const t1 = Date.UTC(2026, 11, 30, 0, 0, 0);
  const t2 = Date.UTC(2026, 11, 31, 0, 0, 0);

  const view = render(
    <UsagePanel
      server={{ ...props.server, usageClient: client }}
      session={{ ...props.session, activeWs: active }}
    />,
  );
  try {
    expect(sent.some((frame) => frame.type === "usage_query")).toBe(true);
    expect(sent.some((frame) => frame.type === "fingerprint_get")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
      target: { value: "7d" },
    });
    const latestQuery = [...sent]
      .reverse()
      .find(
        (frame): frame is Extract<UsageRequest, { type: "usage_query" }> =>
          frame.type === "usage_query",
      );
    expect(latestQuery?.scope).toEqual({ kind: "project", projectId: "proj-1" });
    expect(latestQuery?.window).toBe("7d");

    await act(async () => {
      client.receive({
        type: "usage_result",
        requestId: latestQuery!.requestId,
        result: {
          window: { start: t1, end: t2 + 86_400_000, interval: "day", zone: "UTC" },
          totals: makeTotals(1000, 500, 2000, 300, 400, 0.42, 1),
          series: [
            { start: t1, totals: makeTotals(400, 200, 1000, 100, 150, 0.18) },
            { start: t2, totals: makeTotals(600, 300, 1000, 200, 250, 0.24, 1) },
          ],
          models: [
            {
              backend: "claude",
              model: "claude-opus-5-5",
              attribution: "observed",
              totals: makeTotals(1000, 500, 2000, 300, 400, 0.42),
            },
            {
              backend: "qoder",
              model: "qoder/qmodel_latest",
              attribution: "requested",
              totals: makeTotals(null, null, null, null, null, null, 1),
            },
          ],
          turns: [],
          turnCount: 2,
          unavailableHosts: ["offline-node"],
        },
      });
      client.receive({
        type: "fingerprint_passive",
        workspaceId: "ws-1",
        agentId: "agent-1",
        model: "claude-opus-5-5",
        timestamp: t2,
        evidence: {
          status: "consistent",
          protocol: "agent-sdk",
          observedModels: ["claude-opus-5-5"],
          usageFields: ["inputTokens", "outputTokens"],
          reasoning: "signature-present",
          stopReason: "end_turn",
        },
      });
      await Promise.resolve();
    });

    expect(screen.getByText("3,800")).toBeTruthy();
    expect(screen.getByText("$0.42")).toBeTruthy();
    expect(screen.getByText("1 model records without a reference price")).toBeTruthy();
    expect(screen.getByText("1 offline devices omitted")).toBeTruthy();

    const graph = screen.getByRole("slider");
    expect(graph.getAttribute("aria-valuetext")).toContain("2,100");
    fireEvent.keyDown(graph, { key: "ArrowLeft" });
    expect(graph.getAttribute("aria-valuetext")).toContain("1,700");

    fireEvent.change(screen.getByRole("combobox", { name: "Token metric" }), {
      target: { value: "reasoningTokens" },
    });
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toContain("250");

    fireEvent.click(screen.getByRole("button", { name: "claude-opus-5-5" }));
    expect(screen.getByText("1,000")).toBeTruthy();
    expect(screen.getByText("2,000")).toBeTruthy();

    expect(screen.getByText("Structurally consistent")).toBeTruthy();
    const detectButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Check model",
    });
    expect(detectButton.disabled).toBe(false);
    fireEvent.click(detectButton);
    expect(sent.at(-1)?.type).toBe("fingerprint_run");
  } finally {
    view.unmount();
    client.disconnect();
  }
});

it("remembers scope, period and metric after remounting without a project", () => {
  const active: Workspace = {
    id: "ws-saved",
    name: "Main",
    project: "Yoke",
    hostId: "local",
    cwd: "D:\\projects\\yoke",
    createdAt: 0,
    agents: [],
    messages: [],
    projectLink: { role: "lead", projectId: "proj-saved" },
  };
  const panel = (activeWs: Workspace) => (
    <UsagePanel {...props} session={{ ...props.session, activeWs }} />
  );
  const first = render(panel(active));
  fireEvent.click(screen.getByRole("button", { name: "Project" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
    target: { value: "30d" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Token metric" }), {
    target: { value: "outputTokens" },
  });
  first.unmount();
  const second = render(panel({ ...active, projectLink: undefined }));
  expect(screen.getByRole("button", { name: "Session" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Time range" }).value).toBe("30d");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Token metric" }).value).toBe(
    "outputTokens",
  );
  second.rerender(panel(active));
  expect(screen.getByRole("button", { name: "Project" }).getAttribute("aria-pressed")).toBe("true");
});

function ConnectedUsage({ hostId }: { hostId: string }) {
  const server = useServer();
  const device = server.hosts.find((host) => host.id === hostId);
  return (
    <>
      <UsagePanel
        server={server}
        session={{
          device,
          missingDevice: !device,
          deviceName: device?.label,
          activeWs: undefined,
          member: undefined,
          deviceModels: [],
        }}
      />
      <DeviceIcon server={server} deviceId={hostId} />
      <DeviceLoad server={server} deviceId={hostId} />
    </>
  );
}

it("routes account changes to the selected host and never leaks local metrics or accounts into a remote session", () => {
  mockOutbox();
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  const { rerender } = render(<ConnectedUsage hostId="local" />);
  const socket = FakeSocket.instances[0];
  act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [],
      hosts: [local, remote],
      config: {
        presets: [],
        models: [],
        accounts: ["studio"],
        defaultAccount: "studio",
      },
    });
    socket.receive({ type: "system_status", ...metrics, quota: [codex] });
  });
  expect(screen.getByRole("meter", { name: "CPU" }).textContent).toContain("23%");
  expect(screen.getByRole("meter", { name: "RAM" }).getAttribute("aria-valuenow")).toBe("25");
  const account = () =>
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Default account" });
  expect(account().value).toBe("studio");
  fireEvent.change(account(), { target: { value: "" } });
  expect(socket.frames().at(-1)).toEqual({
    type: "set_default_account",
    account: null,
    hostId: "local",
  });
  act(() => socket.receive({ type: "default_account", account: null }));
  expect(account().value).toBe("");
  rerender(<ConnectedUsage hostId="forge" />);
  expect(account().value).toBe("work");
  expect(screen.queryByText("studio")).toBeNull();
  expect(screen.queryByText("Codex")).toBeNull();
  expect(screen.getByRole("meter", { name: "CPU" }).textContent).toBe("45%");
  expect(screen.getByRole("meter", { name: "RAM" }).textContent).toBe("2.0 GB / 8.0 GB");
  fireEvent.change(account(), { target: { value: "" } });
  expect(socket.frames().at(-1)).toEqual({
    type: "set_default_account",
    account: null,
    hostId: "forge",
  });
  act(() =>
    socket.receive({
      type: "hosts_update",
      hosts: [local, { ...remote, accounts: undefined, metrics: undefined }],
    }),
  );
  expect(screen.queryByRole("combobox", { name: "Default account" })).toBeNull();
  expect(screen.queryByRole("meter", { name: "CPU" })).toBeNull();
  act(() => socket.receive({ type: "hosts_update", hosts: [local, remote] }));
  act(() => socket.drop());
  expect(account().disabled).toBe(true);
  expect(screen.queryByRole("meter", { name: "CPU" })).toBeNull();
  expect(screen.getByRole("meter", { name: "Qoder CN · Credits" })).toBeTruthy();
  rerender(<ConnectedUsage hostId="missing" />);
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByText("No quota data available")).toBeTruthy();
  expect(screen.queryByRole("meter", { name: "CPU" })).toBeNull();
});
