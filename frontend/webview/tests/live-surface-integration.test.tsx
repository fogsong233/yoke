import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { closePeerConnections } from "../src/transport/browser-peer-pool";
import { DevicePicker } from "../src/devices/DevicePicker";
import { useServer } from "../src/state/useServer";
import { DeviceSurfaces } from "../src/surface/DeviceSurfaces";
import { SurfaceProvider } from "../src/surface/SurfaceProvider";
import { createSurfaceCenter } from "../src/surface/center";
import { FakeSocket } from "./fakeSocket";
import { Devices } from "../src/panels/Devices";
import { ContentView } from "../src/panels/ContentView";
import { focused, initialLayout, open, selected } from "../src/layout/model";
import type { StudioProps } from "../src/studio/types";

const anyWatchId: unknown = expect.stringMatching(/^\S{1,256}$/);
const SAMPLE_JPEG_BASE64 = btoa(
  String.fromCharCode(255, 216, 255, 192, 0, 11, 8, 1, 104, 2, 128, 1, 1, 17, 0, 255, 217),
);

function BrowserPanel({ host }: { host: string }) {
  const connection = useServer();
  return (
    <SurfaceProvider center={connection.surfaceCenter}>
      <DeviceSurfaces hostId={host} />
    </SurfaceProvider>
  );
}

afterEach(() => {
  cleanup();
  closePeerConnections();
  FakeSocket.instances = [];
  vi.unstubAllGlobals();
});

it("lists all devices and opens a screen directly in a streaming content tab", async () => {
  vi.stubGlobal("WebSocket", FakeSocket);
  const desktop = {
    hostId: "desk",
    id: "desktop:primary",
    kind: "desktop",
    title: "Desk display",
    width: 1280,
    height: 720,
    available: true,
    controlMode: "idle",
    geometryEpoch: 1,
  } as const;
  const phone = {
    ...desktop,
    hostId: "phone",
    id: "android:screen",
    kind: "android",
    title: "Phone display",
  };
  const browser = {
    ...desktop,
    id: "browser:default",
    kind: "browser",
    title: "Browser",
    available: false,
    standby: true,
  };
  const hosts = [
    { id: "desk", label: "Desk", connected: true },
    { id: "phone", label: "Phone", connected: true },
    { id: "away", label: "Away", connected: false },
  ];
  const opened = vi.fn();
  function StudioScreens() {
    const server = useServer();
    const [layout, setLayout] = useState(() => initialLayout());
    const tab = selected(focused(layout));
    const app = {
      server,
      controllers: { session: {}, tree: { deviceChats: [] }, inspector: {}, composer: {} },
    } as unknown as StudioProps;
    return (
      <SurfaceProvider center={server.surfaceCenter}>
        <Devices
          app={app}
          deviceId="phone"
          selectDevice={vi.fn()}
          openChat={vi.fn()}
          open={(content) => {
            opened(content);
            setLayout((layout) => open(layout, content));
          }}
        />
        {tab?.kind === "screen" && (
          <ContentView
            key={tab.id}
            {...app}
            tab={tab}
            manual={0}
            revealChat={vi.fn()}
            onOpenFile={vi.fn()}
            onClose={vi.fn()}
            onOperation={vi.fn()}
          />
        )}
      </SurfaceProvider>
    );
  }
  render(<StudioScreens />);
  const socket = FakeSocket.instances[0];
  act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [],
      projects: [],
      hosts,
      config: { models: [], presets: [] },
    });
    const list = socket.frames().find((frame) => frame.type === "surface_list");
    expect(list).toMatchObject({ includeStandby: true });
    socket.receive({
      type: "surface_list",
      requestId: list!.requestId,
      surfaces: [desktop, phone, browser],
    });
  });
  expect(screen.getByRole("button", { name: /Away.*Offline/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Phone display · Live Screen" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Browser · Live Screen" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open preview" })).toBeNull();
  expect(socket.frames().filter((frame) => frame.type === "surface_watch")).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Desk display · Live Screen" }));
  expect(opened).toHaveBeenCalledWith({
    kind: "screen",
    hostId: "desk",
    surfaceId: desktop.id,
    title: desktop.title,
  });
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_watch",
      hostId: "desk",
      surfaceId: desktop.id,
      requestId: anyWatchId,
      tier: "server",
    }),
  );
  expect(screen.queryByRole("button", { name: "Open preview" })).toBeNull();
  const watchCount = (surfaceId: string) =>
    socket
      .frames()
      .filter((frame) => frame.type === "surface_watch" && frame.surfaceId === surfaceId).length;
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Desk display · Live Screen" }));
  await waitFor(() => expect(watchCount(desktop.id)).toBe(2));
  expect(screen.queryByRole("button", { name: "Open preview" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Start Browser" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_watch",
      hostId: "desk",
      surfaceId: browser.id,
      requestId: anyWatchId,
      tier: "server",
    }),
  );
  act(() =>
    socket.receive({
      type: "surface_state",
      surface: { ...browser, available: true, standby: undefined },
      geometryEpoch: 1,
    }),
  );
  expect(screen.getByRole("button", { name: "Browser · Live Screen" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start Browser" })).toBeNull();

  act(() => {
    socket.receive({
      type: "surface_state",
      surface: { ...browser, standby: undefined },
      geometryEpoch: 1,
    });
    socket.receive({ type: "surface_state", surface: browser, geometryEpoch: 1 });
  });
  await waitFor(() => expect(watchCount(browser.id)).toBe(2));
  expect(screen.queryByRole("button", { name: "Browser · Live Screen" })).toBeNull();
  act(() =>
    socket.receive({
      type: "surface_state",
      surface: { ...browser, standby: undefined },
      geometryEpoch: 1,
    }),
  );
  expect(screen.queryByRole("button", { name: "Start Browser" })).toBeNull();
  expect(screen.getByText("Live screen unavailable.")).toBeTruthy();
});

it("waits for Android projection, requests the first server frame, refreshes and releases on collapse", async () => {
  vi.stubGlobal("WebSocket", FakeSocket);
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:android";
      static revokeObjectURL = revoke;
    },
  );
  const target = { hostId: "phone", surfaceId: "android:screen" };
  const surface = {
    hostId: target.hostId,
    id: target.surfaceId,
    kind: "android",
    title: "Android 屏幕",
    width: 1280,
    height: 720,
    available: true,
    controlMode: "idle",
    projection: "idle",
    geometryEpoch: 1,
  };
  const host = { id: "phone", label: "Android", connected: true, taskChat: true, codexOnly: true };
  const start = vi.fn();
  function PhonePanel() {
    const connection = useServer();
    return (
      <SurfaceProvider center={connection.surfaceCenter}>
        <DevicePicker
          hosts={[host]}
          onClose={vi.fn()}
          onSelect={vi.fn()}
          actions={{ current: "phone", workspaceId: "active", chats: [], open: vi.fn(), start }}
        />
      </SurfaceProvider>
    );
  }
  render(<PhonePanel />);
  const socket = FakeSocket.instances[0];
  const sent = (type: string) => socket.frames().filter((frame) => frame.type === type);
  const state = (projection: string) =>
    act(() =>
      socket.receive({
        type: "surface_state",
        surface: { ...surface, projection },
        geometryEpoch: 1,
      }),
    );
  act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [],
      projects: [],
      hosts: [host],
      config: { models: [], presets: [], commands: [] },
    });
    socket.receive({
      type: "surface_list",
      requestId: sent("surface_list")[0].requestId,
      surfaces: [surface],
    });
  });
  expect(screen.queryByText(/Update this device/)).toBeNull();
  expect(await screen.findByText("On-demand sharing")).toBeTruthy();
  expect(sent("surface_watch")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Take control" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View screen" }));
  await screen.findByText("Snapshot");
  expect(sent("surface_watch")).toEqual([
    { type: "surface_watch", requestId: anyWatchId, ...target, tier: "server" },
  ]);
  state("requesting");
  expect(screen.getByText("Waiting for phone approval")).toBeTruthy();
  expect(screen.getByText(/sharing notification/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Take control" }).disabled).toBe(
    true,
  );
  expect(sent("surface_snapshot")).toHaveLength(0);
  state("active");
  state("active");
  expect(sent("surface_snapshot")).toHaveLength(1);
  const { requestId } = sent("surface_snapshot")[0];
  expect(requestId).toBeTypeOf("string");
  act(() =>
    socket.receive({
      type: "surface_frame",
      hostId: "phone",
      requestId,
      geometryEpoch: 1,
      data: SAMPLE_JPEG_BASE64,
      meta: {
        surfaceId: target.surfaceId,
        width: 640,
        height: 360,
        bytes: 17,
        tier: "server",
        seq: 1,
        timestamp: Date.now(),
        mime: "image/jpeg",
      },
    }),
  );
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:android");
  expect(screen.queryByText(/sharing notification/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Get snapshot" }));
  expect(sent("surface_snapshot")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  expect(sent("surface_lease_grant")).toEqual([
    expect.objectContaining({ ...target, holder: "human", workspaceId: "active" }),
  ]);
  act(() => socket.receive({ type: "surface_error", ...target, operation: "surface_lease_grant" }));
  expect(screen.getByRole("alert").textContent).toContain("The phone denied control");
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:android");
  expect(sent("surface_unwatch")).toEqual([{ type: "surface_unwatch", ...target }]);
  state("idle");
  expect(screen.getByText("On-demand sharing")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New chat on Android" }));
  expect(start).toHaveBeenCalledWith("phone", false);
});

it("drives LiveViewport controls end-to-end through useServer, SurfaceProvider, and wire protocol", async () => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:surface-integration";
      static revokeObjectURL = () => {};
    },
  );

  const surface = {
    hostId: "desktop",
    id: "browser:default",
    kind: "browser",
    title: "Browser",
    width: 1280,
    height: 720,
    available: true,
    controlMode: "idle",
    geometryEpoch: 0,
  } as const;

  const panel = render(<BrowserPanel host="desktop" />);
  const socket = FakeSocket.instances[0];
  expect(socket).toBeDefined();
  act(() => {
    socket.open();
    socket.receive({
      type: "init",
      workspaces: [],
      projects: [],
      hosts: [],
      models: [],
      presets: [],
      config: {},
    });
  });

  const initialList = socket.frames().find((frame) => frame.type === "surface_list");
  expect(initialList?.requestId).toBeTypeOf("string");
  expect(socket.frames().some((frame) => frame.type === "surface_watch")).toBe(false);

  act(() => {
    socket.receive({
      type: "surface_list",
      requestId: initialList!.requestId,
      surfaces: [surface],
    });
  });

  const preview = await screen.findByRole("button", { name: "Open preview" });
  expect(socket.frames().some((frame) => frame.type === "surface_watch")).toBe(false);

  fireEvent.click(preview);
  await screen.findByText("Snapshot");
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_watch",
      requestId: anyWatchId,
      hostId: "desktop",
      surfaceId: "browser:default",
      tier: "server",
    }),
  );
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_snapshot",
      hostId: "desktop",
      surfaceId: "browser:default",
    }),
  );
  act(() => {
    socket.receive({
      type: "surface_frame",
      hostId: "desktop",
      geometryEpoch: 0,
      data: SAMPLE_JPEG_BASE64,
      meta: {
        surfaceId: "browser:default",
        width: 640,
        height: 360,
        bytes: 17,
        tier: "server",
        seq: 1,
        timestamp: Date.now(),
        mime: "image/jpeg",
      },
    });
  });
  await waitFor(() =>
    expect(panel.container.querySelector("img")?.src).toBe("blob:surface-integration"),
  );

  fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual(
      expect.objectContaining({
        type: "surface_lease_grant",
        hostId: "desktop",
        surfaceId: "browser:default",
        holder: "human",
      }),
    ),
  );
  const now = Date.now();
  act(() => {
    socket.receive({
      type: "surface_state",
      geometryEpoch: 0,
      surface: {
        ...surface,
        controlMode: "human",
        lease: {
          leaseId: "lease-human-1",
          holder: "human",
          grantedAt: now,
          expiresAt: now + 30000,
        },
      },
    });
  });
  await screen.findByText("Manual control");

  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_human_input",
      inputSeq: 1,
      hostId: "desktop",
      surfaceId: "browser:default",
      leaseId: "lease-human-1",
      input: { type: "nav", action: "reload" },
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Return to AI" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_lease_revoke",
      hostId: "desktop",
      surfaceId: "browser:default",
      leaseId: "lease-human-1",
      reason: "hand-back",
    }),
  );
  act(() => {
    socket.receive({
      type: "surface_state",
      geometryEpoch: 0,
      surface: {
        ...surface,
        controlMode: "idle",
      },
    });
  });
  await waitFor(() =>
    expect(socket.frames()).toContainEqual(
      expect.objectContaining({
        type: "surface_lease_grant",
        hostId: "desktop",
        surfaceId: "browser:default",
        holder: "ai",
      }),
    ),
  );
  act(() => {
    socket.receive({
      type: "surface_state",
      geometryEpoch: 0,
      surface: {
        ...surface,
        controlMode: "ai",
        lease: {
          leaseId: "lease-ai-1",
          holder: "ai",
          grantedAt: now,
          expiresAt: now + 30000,
        },
      },
    });
  });
  await screen.findByText("AI control");

  const listCountBeforeStop = socket
    .frames()
    .filter((frame) => frame.type === "surface_list").length;
  fireEvent.click(screen.getByRole("button", { name: "Revoke control now" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_lease_revoke",
      hostId: "desktop",
      surfaceId: "browser:default",
      reason: "emergency-stop",
    }),
  );
  await waitFor(() =>
    expect(socket.frames().filter((frame) => frame.type === "surface_list").length).toBeGreaterThan(
      listCountBeforeStop,
    ),
  );
  const stopStateQuery = socket
    .frames()
    .filter((frame) => frame.type === "surface_list")
    .at(-1);
  act(() => {
    socket.receive({
      type: "surface_list",
      requestId: stopStateQuery!.requestId,
      surfaces: [{ ...surface, controlMode: "idle" }],
    });
  });
  await screen.findByText("View only");
  await waitFor(() => expect(screen.queryByText("Checking control status")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_unwatch",
      hostId: "desktop",
      surfaceId: "browser:default",
    }),
  );
});

it("routes replies through the authenticated socket and the exact pending request", () => {
  const center = createSurfaceCenter();
  const socket = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };
  const old = { ...socket };
  const first = vi.fn();
  const second = vi.fn();
  const broadcast = vi.fn();
  const changed = vi.fn();
  center.subscribe(broadcast, changed);
  expect(center.request({ type: "surface_list" }, first)).toBe(false);
  center.up(socket);
  expect(center.request({ type: "surface_list", requestId: "first" }, first)).toBe(true);
  expect(center.request({ type: "surface_list", requestId: "second" }, second)).toBe(true);
  center.receive(old, { type: "surface_list", requestId: "first", surfaces: [] });
  center.receive(socket, { type: "surface_list", surfaces: [] });
  expect(broadcast).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  center.receive(socket, { type: "surface_list", requestId: "second", surfaces: [] });
  expect(second).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  center.disconnect();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(changed.mock.calls).toEqual([[true], [false]]);
  center.receive(socket, { type: "surface_list", requestId: "first", surfaces: [] });
  expect(first).not.toHaveBeenCalled();
});
