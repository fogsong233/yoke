/// <reference types="node" />
import { readFileSync } from "node:fs";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { SettingsDialog } from "../src/workspace/SettingsDialog";
import { recordTransfer } from "../src/state/peerStatus";
import { readRoundTrip } from "../src/transport/peer-transfer";
import { parseRoute, routeHash } from "../src/core/navigation";

afterEach(() => vi.unstubAllGlobals());
const hosts = [
  { id: "one", label: "Windows", type: "remote" as const, connected: true },
  { id: "two", label: "WSL", type: "remote" as const, connected: false },
];
const peerWorkspaces = [
  { id: "cold", name: "Cache", hostId: "two" },
  { id: "live", name: "Team", hostId: "one" },
];

it("keeps the P2P grid shrinkable even when a different workspace has a long name", () => {
  const name = "feature/" + "x".repeat(80);
  const ui = render(
    <>
      <style>{readFileSync("src/workspace/settings.css", "utf8")}</style>
      <SettingsDialog
        models={[]}
        hosts={hosts}
        peerWorkspaces={[{ ...peerWorkspaces[0], name }, peerWorkspaces[1]]}
        activeId="live"
        centerSettings={false}
        selectedTab="P2P"
        onClose={vi.fn()}
      />
    </>,
  );
  const select = ui.getByLabelText("Workspace") as HTMLSelectElement;
  expect(select.value).toBe("live");
  expect(getComputedStyle(select.closest(".peer-panel")!).gridTemplateColumns).toBe(
    "minmax(0, 1fr)",
  );
  expect(getComputedStyle(select).textOverflow).toBe("ellipsis");
  fireEvent.change(select, { target: { value: "cold" } });
  expect(select.selectedOptions[0].textContent).toContain(name);
  expect(ui.getByText("Node offline")).toBeTruthy();
});

it("distinguishes live device status from verified transfers, isolated to the chosen workspace", () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const props = {
    models: [],
    hosts,
    peerWorkspaces,
    activeId: "live",
    connected: true,
    centerSettings: false,
    selectedTab: "P2P",
    onClose: vi.fn(),
  };
  const ui = render(<SettingsDialog {...props} />);
  expect(routeHash({ settings: "P2P" })).toBe("#/settings/p2p");
  expect(parseRoute("#/settings/p2p").settings).toBe("P2P");
  expect(ui.getByText("Node online")).toBeTruthy();
  expect(ui.getByText(/No transfers/)).toBeTruthy();
  expect(ui.queryByText("Save changes")).toBeNull();
  const sample = { at: Date.now(), direction: "Download" as const, size: 8192, duration: 500 };
  act(() => recordTransfer("live", { ...sample, route: "direct", rtt: 21 }));
  expect(ui.getByText("P2P direct")).toBeTruthy();
  expect(ui.getByText("21 ms")).toBeTruthy();
  expect(ui.getByText("16.0 KB/s")).toBeTruthy();
  fireEvent.change(ui.getByLabelText("Workspace"), { target: { value: "cold" } });
  expect(ui.getByText("Node offline")).toBeTruthy();
  expect(ui.queryByText("P2P direct")).toBeNull();
  act(() => recordTransfer("cold", { ...sample, route: "relay" }));
  expect(ui.getByText("TURN relay")).toBeTruthy();
  expect(ui.queryByText("Round trip")).toBeNull();
  act(() => recordTransfer("cold", { ...sample, route: "server" }));
  expect(ui.getByText("Via server")).toBeTruthy();
  act(() => recordTransfer("cold", { at: Date.now(), failure: "turn" }));
  expect(ui.getByText(/Direct connection failed/)).toBeTruthy();
  expect(ui.queryByText("Via server")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("shows an empty device list without accessing private configuration", () => {
  const ui = render(
    <SettingsDialog models={[]} centerSettings={false} selectedTab="P2P" onClose={vi.fn()} />,
  );
  expect(ui.getByText(/Open a workspace/)).toBeTruthy();
  expect(ui.queryByRole("combobox")).toBeNull();
});

it("uses the selected candidate pair RTT, omitting missing samples", async () => {
  const stats = new Map<string, unknown>();
  const pc = { getStats: () => Promise.resolve(stats) } as unknown as RTCPeerConnection;
  expect(await readRoundTrip(pc)).toBeUndefined();
  stats.set("transport", { type: "transport", selectedCandidatePairId: "active" });
  stats.set("active", { type: "candidate-pair", currentRoundTripTime: 0.031 });
  stats.set("other", {
    type: "candidate-pair",
    nominated: true,
    state: "succeeded",
    currentRoundTripTime: 1,
  });
  expect(await readRoundTrip(pc)).toBe(31);
});
