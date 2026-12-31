import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useServer, type HostInfo, type QuotaEntry, type Workspace } from "../src/state/useServer";
import { orderedLimits, type UsageProps } from "../src/usage/quota";
import { UsagePanel, UsageIcon } from "../src/usage/UsagePanel";
import { DeviceIcon, DeviceLoad } from "../src/usage/DeviceLoad";
import { tokenSeries } from "../src/usage/tokens";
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
    workspaces: [],
    accounts: ["studio"],
    defaultAccount: "studio",
    setDefaultAccount: () => true,
    systemStatus: { quota: [codex, claude, qoder] },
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

it("does not pick a model pool by utilization when a backend exposes multiple pools", () => {
  const agent = {
    id: "a",
    name: "A",
    avatar: "",
    color: "",
    isDefault: true,
    model: "agy/gemini-4-carbon",
  };
  const quota: QuotaEntry[] = [
    { ...claude, source: "agy", label: "Gemini", fiveHour: { utilization: 0.15, resetsAt } },
    { ...claude, source: "agy", label: "Other" },
  ];
  const session = {
    ...props.session,
    device: { ...local, quota },
    deviceModels: [{ id: agent.model, label: "Gemini", backend: "agy" as const }],
  };
  render(
    <>
      <UsagePanel {...props} session={session} targetAgent={agent} />
      <UsageIcon {...props} session={session} targetAgent={agent} />
    </>,
  );
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByRole("img").getAttribute("aria-label")).not.toContain("95%");
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: "Quota account" });
  const option = within(picker).getByRole<HTMLOptionElement>("option", { name: /Gemini/ });
  fireEvent.change(picker, { target: { value: option.value } });
  expect(screen.getByRole("meter").textContent).toBe("15%");
});

it("follows the active account, allows inspection, and refreshes reset times only in the mounted panel", () => {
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
  expect(screen.getByText("Resets 2h")).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(screen.getByText("Resets 1h59m")).toBeTruthy();
  const picker = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Quota account" });
  const option = within(picker()).getByRole<HTMLOptionElement>("option", { name: "Qoder CN" });
  fireEvent.change(picker(), { target: { value: option.value } });
  expect(screen.getByRole("meter", { name: "Qoder CN · Credits" }).textContent).toContain(
    "33 / 600 left",
  );
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("95%");
  rerender(panel(peer));
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("80%");
  expect(screen.getByRole("meter", { name: "Codex · 5h" }).dataset.tone).toBe("warning");
  expect(screen.getByRole("meter", { name: "Codex · 7d" }).dataset.tone).toBeUndefined();
  expect(screen.getAllByText("Resets 1h59m")).toHaveLength(2);
  rerender(panel({ ...primary, account: "not-present" }));
  expect(screen.getByRole("img").getAttribute("aria-label")).not.toContain("95%");
  expect(screen.queryByRole("meter")).toBeNull();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps peak context distinct from spent thinking tokens across loaded scopes and calendar windows", () => {
  const now = new Date(2026, 11, 31, 12).getTime();
  function workspace(id: string, projectId: string): Workspace {
    return {
      id,
      name: id,
      project: "same path",
      hostId: id,
      cwd: "D:\\projects\\yoke",
      createdAt: 0,
      agents: [],
      projectLink: { role: "worker", projectId },
      messages: [1, 2, 3, 4].map((i) => ({
        kind: "agent",
        id: "m" + i,
        agentId: "a",
        model: i === 2 ? "second" : "first",
        timestamp: now - [0, 1, 8, 30][i - 1] * 86400000,
        status: "done",
        content: "",
        context: { tokens: 100 * i, window: 2000 },
        thinking: { tokens: 30 * i, durationMs: 42 },
      })),
    };
  }
  const active = workspace("one", "proj");
  const group = [active, workspace("two", "proj"), workspace("third", "elsewhere")];
  const read = (scope: "session" | "project" | "all", days: 1 | 7 | 30) =>
    tokenSeries(group, active, scope, days, now);
  expect(read("session", 1).peak).toBe(100);
  expect(read("session", 7).peak).toBe(200);
  expect(read("project", 7).thinking).toBe(180);
  expect(read("all", 30).thinking).toBe(540);
  expect(read("all", 30).peak).toBe(300);
  expect(read("all", 30).models).toHaveLength(2);
  expect(read("all", 30).points.map((p) => p.thinking)).toEqual([270, 180, 90]);
  expect(tokenSeries(group, undefined, "session", 1, now).peak).toBeUndefined();
  expect(
    tokenSeries(group, { ...active, projectLink: undefined }, "project", 1, now).peak,
  ).toBeUndefined();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  render(
    <UsagePanel
      server={{ ...props.server, workspaces: group }}
      session={{ ...props.session, activeWs: active }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Project" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
    target: { value: "7" },
  });
  const graph = screen.getByRole("slider");
  expect(graph.getAttribute("aria-valuetext")).toContain("100");
  fireEvent.keyDown(graph, { key: "ArrowLeft" });
  expect(graph.getAttribute("aria-valuetext")).toContain("200");
  fireEvent.change(screen.getByRole("combobox", { name: "Token metric" }), {
    target: { value: "thinking" },
  });
  expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toContain("60");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Check" }).disabled).toBe(true);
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
