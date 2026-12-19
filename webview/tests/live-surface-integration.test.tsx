import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocketClient, { WebSocketServer } from "ws";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExecutionNode } from "../../service/src/node/execution";
import { Server } from "../../service/src/server/local/server";
import { nodeRtc } from "../../service/src/node/rtc";
import { closePeerConnections } from "../src/panels/browser-peer-pool";
import { useServer } from "../src/state/useServer";
import { DeviceSurfaces } from "../src/surface/DeviceSurfaces";
import { SurfaceProvider } from "../src/surface/SurfaceProvider";
import { createSurfaceCenter } from "../src/surface/center";

function BrowserPanel({ host }: { host: string }) {
  const connection = useServer();
  return (
    <SurfaceProvider center={connection.surfaceCenter}>
      <DeviceSurfaces hostId={host} />
    </SurfaceProvider>
  );
}

it.each([
  ["local", "Snapshot"],
  ["remote", "Snapshot"],
  ["remote", "Direct"],
])(
  "runs %s Center surface controls through the %s viewport and fake CDP",
  async (mode, route) => {
    const root = mkdtempSync(path.join(tmpdir(), "surface-browser-e2e-"));
    const cdp = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    let center: Server | undefined;
    let node: ExecutionNode | undefined;
    let panel: ReturnType<typeof render> | undefined;
    const commands: string[] = [];
    cdp.on("connection", (connection) => {
      connection.on("message", (data: Buffer) => {
        const { id, method, params } = JSON.parse(data.toString()) as {
          id: number;
          method: string;
          params?: { clip?: { scale: number } };
        };
        commands.push(method);
        let result: object = {};
        if (method === "Target.createTarget") result = { targetId: "tab" };
        if (method === "Target.attachToTarget") result = { sessionId: "page" };
        if (method === "Page.getLayoutMetrics")
          result = {
            cssVisualViewport: { clientWidth: 1280, clientHeight: 720, pageX: 0, pageY: 0 },
          };
        if (method === "Page.captureScreenshot") {
          expect(params?.clip?.scale).toBe(route === "Snapshot" ? 0.5 : 1);
          result = {
            data: Buffer.from([
              255, 216, 255, 192, 0, 11, 8, 1, 104, 2, 128, 1, 1, 17, 0, 255, 217,
            ]).toString("base64"),
          };
        }
        connection.send(JSON.stringify({ id, result }));
      });
    });
    try {
      await once(cdp, "listening");
      const address = cdp.address();
      if (!address || typeof address === "string") throw Error("Missing CDP listener");
      const token = randomBytes(32).toString("base64url");
      const live = `[live_browser]\nmode="attach"\nws_endpoint="ws://127.0.0.1:${address.port}/cdp"\n`;
      const config =
        mode === "local"
          ? live
          : `[node]\nenabled=false\n[auth]\nusername="tester"\npassword="surface-test"\n` +
            `session_secret="${token}"\n[nodes.desktop]\nlabel="Desktop"\n` +
            `token_sha256="${createHash("sha256").update(token).digest("hex")}"\n`;
      writeFileSync(path.join(root, "config.toml"), config);
      vi.stubEnv("AGENT_TEAM_HOST", "127.0.0.1");
      center = new Server(0, root, root, { AGENT_TEAM_STUN: "" });
      const port = await center.listening;
      let cookie: string | undefined;
      if (mode === "remote") {
        const login = await fetch(`http://127.0.0.1:${port}/login`, {
          method: "POST",
          body: new URLSearchParams({ username: "tester", password: "surface-test" }),
          redirect: "manual",
        });
        cookie = login.headers.get("set-cookie")?.split(";")[0];
        expect(cookie).toBeDefined();
        const base = path.join(root, "device");
        mkdirSync(base);
        writeFileSync(
          path.join(base, "config.toml"),
          `[server]\nenabled=false\n[node]\nid="desktop"\nurl="ws://127.0.0.1:${port}/api/node"\ntoken="${token}"\n` +
            live,
        );
        node = new ExecutionNode(base);
      }
      vi.stubGlobal(
        "WebSocket",
        class extends WebSocketClient {
          constructor() {
            super(`ws://127.0.0.1:${port}`, cookie ? { headers: { cookie } } : {});
          }
        },
      );
      vi.stubGlobal(
        "URL",
        class extends URL {
          static createObjectURL = () => "blob:surface-integration";
          static revokeObjectURL = () => {};
        },
      );
      if (route === "Direct") {
        const rtc = await nodeRtc();
        const fetchPanel = fetch;
        vi.stubGlobal(
          "RTCPeerConnection",
          class {
            constructor(options: Parameters<typeof rtc>[0]) {
              return rtc(options);
            }
          },
        );
        vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
          const headers = new Headers(init.headers);
          if (cookie) headers.set("cookie", cookie);
          return fetchPanel(new URL(url, `http://127.0.0.1:${port}`), { ...init, headers });
        });
      }
      panel = render(<BrowserPanel host={mode === "local" ? "local" : "desktop"} />);
      const preview = await screen.findByRole("button", { name: "打开预览" });
      expect(cdp.clients.size).toBe(0);
      fireEvent.click(preview);
      await screen.findByText(route, {}, { timeout: 6000 });
      await waitFor(() => expect(commands).toContain("Page.captureScreenshot"));
      await waitFor(() =>
        expect(panel?.container.querySelector("img")?.src).toBe("blob:surface-integration"),
      );

      fireEvent.click(screen.getByRole("button", { name: "接管" }));
      await screen.findByText("人工接管中");
      fireEvent.click(screen.getByRole("button", { name: "刷新" }));
      await waitFor(() => expect(commands).toContain("Page.reload"));
      fireEvent.click(screen.getByRole("button", { name: "交回 AI" }));
      await screen.findByText("AI 控制中");
      fireEvent.click(screen.getByRole("button", { name: "急停撤权" }));
      await screen.findByText("只读观看");
      await waitFor(() => expect(screen.queryByText("正在确认控制状态")).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "收起预览" }));
      await waitFor(() => expect(cdp.clients.size).toBe(0));
      expect(commands).toContain("Target.closeTarget");
    } finally {
      panel?.unmount();
      closePeerConnections();
      node?.close();
      center?.close();
      for (const client of cdp.clients) client.terminate();
      await new Promise<void>((resolve) => cdp.close(() => resolve()));
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  12000,
);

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
