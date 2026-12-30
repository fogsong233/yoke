import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useServer, type HostInfo, type QuotaEntry } from "../src/state/useServer";
import { orderedLimits, type UsageProps } from "../src/usage/quota";
import { UsageBar } from "../src/usage/UsageBar";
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
  },
  session: { device: local, deviceName: local.label, missingDevice: false },
};
const toggle = () => screen.getByRole("button", { name: "Usage" });
const dialog = () => screen.getByRole("dialog", { name: "Usage" });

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

it("summarizes the most constrained account per period, then shows every window and live resets above the bar", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(fetchedAt);
  render(
    <main className="studio">
      <section className="canvas-group">
        <UsageBar {...props} />
      </section>
    </main>,
  );
  const button = toggle();
  const bar = within(button);
  expect(bar.getByText("5h").title).toBe("Claude · studio · 5h · 95%");
  expect(bar.getByText("5h").dataset.tone).toBe("critical");
  expect(bar.getByText("Credits").dataset.tone).toBe("warning");
  expect(bar.getByText("7d").dataset.tone).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 410, 220, 27));
  button.focus();
  fireEvent.click(button);
  expect(dialog().parentElement).toBe(screen.getByRole("main"));
  expect(dialog().style.left).toBe("20px");
  expect(dialog().style.maxHeight).toBe("398px");
  const details = within(dialog());
  expect(details.getAllByRole("meter")).toHaveLength(4);
  expect(details.getByRole("meter", { name: "Codex · 5h" }).dataset.tone).toBe("warning");
  expect(details.getByRole("meter", { name: "Qoder CN · Credits" }).textContent).toBe(
    "33 / 600 left",
  );
  expect(details.getAllByText("Resets 2h")).toHaveLength(3);
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(details.getAllByText("Resets 1h59m")).toHaveLength(3);
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(vi.getTimerCount()).toBe(0);
});

function ConnectedUsage({ hostId }: { hostId: string }) {
  const server = useServer();
  const device = server.hosts.find((host) => host.id === hostId);
  return (
    <UsageBar
      server={server}
      session={{ device, missingDevice: !device, deviceName: device?.label }}
    />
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
  expect(within(toggle()).getByTitle("CPU").textContent).toBe("23%");
  expect(within(toggle()).getByTitle("RAM").textContent).toBe("25%");
  fireEvent.click(toggle());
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
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("meter", { name: "CPU" })).toBeNull();
  act(() => socket.receive({ type: "hosts_update", hosts: [local, remote] }));
  act(() => socket.drop());
  expect(account().disabled).toBe(true);
  expect(screen.queryByRole("meter", { name: "CPU" })).toBeNull();
  expect(screen.getByRole("meter", { name: "Qoder CN · Credits" })).toBeTruthy();
  rerender(<ConnectedUsage hostId="missing" />);
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByText("No quota data available")).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
});
