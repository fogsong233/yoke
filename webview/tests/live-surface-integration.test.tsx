import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { closePeerConnections } from "../src/panels/browser-peer-pool";
import { useServer } from "../src/state/useServer";
import { DeviceSurfaces } from "../src/surface/DeviceSurfaces";
import { SurfaceProvider } from "../src/surface/SurfaceProvider";
import { createSurfaceCenter } from "../src/surface/center";
import { FakeSocket } from "./fakeSocket";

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

  const preview = await screen.findByRole("button", { name: "打开预览" });
  expect(socket.frames().some((frame) => frame.type === "surface_watch")).toBe(false);

  fireEvent.click(preview);
  await screen.findByText("Snapshot");
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_watch",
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

  fireEvent.click(screen.getByRole("button", { name: "接管" }));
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
  await screen.findByText("人工接管中");

  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() =>
    expect(socket.frames()).toContainEqual({
      type: "surface_human_input",
      hostId: "desktop",
      surfaceId: "browser:default",
      leaseId: "lease-human-1",
      input: { type: "nav", action: "reload" },
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "交回 AI" }));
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
  await screen.findByText("AI 控制中");

  const listCountBeforeStop = socket
    .frames()
    .filter((frame) => frame.type === "surface_list").length;
  fireEvent.click(screen.getByRole("button", { name: "急停撤权" }));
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
  await screen.findByText("只读观看");
  await waitFor(() => expect(screen.queryByText("正在确认控制状态")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "收起预览" }));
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
