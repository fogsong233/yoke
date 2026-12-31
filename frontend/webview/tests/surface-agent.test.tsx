import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentControl, AddressBar } from "../src/surface/AgentControl";
import { SurfaceContext } from "../src/surface/surface-context";
import type { SurfaceCenter } from "../src/surface/transport";
import type { SurfaceInfo } from "../src/surface/types";
import type { Workspace } from "../src/state/useServer";
import type { PermissionsState } from "yoke-wire/protocol/permissions";

afterEach(cleanup);
const surface: SurfaceInfo = {
  id: "browser:work",
  kind: "browser",
  hostId: "linux",
  title: "Work",
  available: true,
  width: 1280,
  height: 720,
  agentControl: true,
  controlMode: "human",
};
const workspace = {
  id: "ws",
  name: "App",
  hostId: "windows",
  agents: [
    { id: "one", name: "Ada" },
    { id: "two", name: "Ben" },
  ],
} as Workspace;

it("shows read-only delegation by target and agent, and blocks an agent denied observation", () => {
  const send = vi.fn(() => true);
  const center: SurfaceCenter = {
    connected: () => true,
    send,
    request: () => false,
    disconnect: () => {},
    subscribe: () => () => {},
  };
  const permissionState: PermissionsState = {
    type: "permissions_state",
    revision: 1,
    pending: [],
    active: [],
    rules: [
      { hostId: "windows", modes: { view: "deny" } },
      { projectId: "p", hostId: "linux", modes: { input: "deny" } },
      { workspaceId: "ws", agentId: "one", modes: { view: "deny" } },
    ],
  };
  const current: Workspace = {
    ...workspace,
    portable: true,
    libraryHostId: "windows",
    projectLink: { role: "worker", projectId: "p" },
  };
  const view = (s: SurfaceInfo) => (
    <SurfaceContext.Provider
      value={{ center, workspace: current, surfaces: [s], permissions: permissionState }}
    >
      <AgentControl surface={s} ready release="mine" />
    </SurfaceContext.Provider>
  );
  const { rerender } = render(view(surface));
  expect(screen.queryByLabelText("Control agent")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose agent" }));
  fireEvent.change(screen.getByLabelText("Control agent"), { target: { value: "one" } });
  fireEvent.click(screen.getByRole("button", { name: "Blocked" }));
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Control agent"), { target: { value: "two" } });
  expect(screen.getByText(/Input is blocked by policy/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Hand over to agent" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Allow read-only" }));
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      agentId: "two",
      hostId: "linux",
      type: "surface_delegate",
      readOnly: true,
    }),
  );
  permissionState.active.push({
    id: "id",
    workspaceId: "ws",
    agentId: "two",
    agentName: "Ben",
    hostId: "linux",
    action: "view",
    target: surface.id,
    expiresAt: Date.now() + 300000,
  });
  rerender(
    view({
      ...surface,
      controller: { workspaceId: "ws", agentId: "two", runId: "turn" },
      controlMode: "ai",
    }),
  );
  expect(screen.getByRole("status").textContent).toContain("Read-only access for Ben");
});

it("requests observation explicitly even if the agent could receive full control", () => {
  const send = vi.fn(() => true);
  const center: SurfaceCenter = {
    connected: () => true,
    send,
    request: () => false,
    disconnect: () => {},
    subscribe: () => () => {},
  };
  const permissions: PermissionsState = {
    type: "permissions_state",
    revision: 0,
    pending: [],
    active: [],
    rules: [],
  };
  render(
    <SurfaceContext.Provider value={{ center, workspace, surfaces: [surface], permissions }}>
      <AgentControl surface={surface} ready release="mine" />
    </SurfaceContext.Provider>,
  );
  expect(screen.queryByLabelText("Control agent")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose agent" }));
  fireEvent.change(screen.getByLabelText("Control agent"), { target: { value: "one" } });
  expect(screen.getByRole("button", { name: "Hand over to agent" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Allow read-only" }));
  expect(send).toHaveBeenCalledWith({
    type: "surface_delegate",
    workspaceId: "ws",
    agentId: "one",
    hostId: "linux",
    surfaceId: surface.id,
    release: "mine",
    ttlMs: 300000,
    readOnly: true,
  });
  expect(
    screen.getByRole("button", { name: "Waiting for approval…" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("delegates a watched tab to a specific remote member, and handles a synchronous denial", () => {
  let receive: Parameters<SurfaceCenter["subscribe"]>[0] = () => {};
  const send = vi.fn(() => {
    receive({
      type: "surface_error",
      operation: "surface_delegate",
      hostId: "linux",
      surfaceId: "browser:work",
      message: "Grant expired",
    });
    return true;
  });
  const center: SurfaceCenter = {
    connected: () => true,
    send,
    request: () => false,
    disconnect: () => {},
    subscribe: (cb) => {
      receive = cb;
      return () => {};
    },
  };
  const renderAgent = (s: SurfaceInfo, w = workspace) => (
    <SurfaceContext.Provider value={{ center, workspace: w, surfaces: [s] }}>
      <AgentControl surface={s} ready release="mine" />
    </SurfaceContext.Provider>
  );
  const view = render(renderAgent(surface));
  expect(screen.queryByLabelText("Control agent")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose agent" }));
  expect(screen.queryByRole("button", { name: "Allow read-only" })).toBeNull();
  const button = screen.getByRole("button", { name: "Hand over to agent" });
  fireEvent.click(button);
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Control agent"), { target: { value: "two" } });
  fireEvent.click(button);
  expect(send).toHaveBeenCalledWith({
    type: "surface_delegate",
    hostId: "linux",
    surfaceId: "browser:work",
    agentId: "two",
    workspaceId: "ws",
    release: "mine",
    ttlMs: 300000,
  });
  expect(screen.getByText("Grant expired")).toBeTruthy();
  view.rerender(
    renderAgent({
      ...surface,
      controlMode: "ai",
      controller: { workspaceId: "ws", agentId: "two", runId: "1234567890" },
    }),
  );
  expect(screen.getByRole("status").textContent).toContain("Ben");
  view.rerender(renderAgent(surface, { ...workspace, archivedAt: 123 }));
  expect(screen.queryByRole("button")).toBeNull();
});
it("normalizes an address without accepting local files or credentials", () => {
  const navigate = vi.fn(() => true);
  render(<AddressBar navigate={navigate} />);
  const go = (value: string) => {
    fireEvent.change(screen.getByLabelText("Browser address"), { target: { value } });
    fireEvent.click(screen.getByText("Go"));
  };
  go("file:///private");
  go("https://user:pass@example.org");
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeTruthy();
  go("example.org");
  expect(navigate).toHaveBeenCalledWith("https://example.org/");
});
