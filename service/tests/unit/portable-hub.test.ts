import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RemoteHost } from "../../src/server/core/remote";
import { Channel } from "../../src/protocol/channel";
import { Libraries } from "../../src/server/core/libraries";
import { createHash } from "node:crypto";

it("keeps old text readable if one legacy attachment cannot be proxied", async () => {
  const host = new RemoteHost("desktop", "test", undefined, () => {});
  const hub = new Libraries(
    { get: () => undefined, put: () => {}, remove: () => {}, clear: () => {} },
    () => {},
    () => false,
    () => ({}),
  );
  hub.attach(host);
  host.libraryId = randomUUID();
  host.onLibrary!({
    id: host.libraryId,
    frame: {
      type: "library_snapshot",
      workspaces: [{ id: "w", agents: [], cwd: "/tmp" }],
      projects: [],
      issues: {},
    },
  });
  vi.spyOn(host, "connected", "get").mockReturnValue(true);
  const data = JSON.stringify({
    type: "workspace_messages",
    workspaceId: "w",
    messages: [
      {
        id: "m",
        content: "body",
        images: [{ url: "uploads/1-x.bmp" }, { url: "uploads/2-y.png" }],
      },
    ],
  });
  vi.spyOn(host, "request").mockResolvedValue({
    tag: createHash("sha256").update(data).digest("hex"),
    data,
  });
  const reply = vi.fn();
  await hub.route({ type: "load_messages", workspaceId: "w" }, reply);
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({
      messages: [
        {
          id: "m",
          content: "body",
          images: [{ url: "api/library/desktop/" + host.libraryId + "/uploads/2-y.png" }],
        },
      ],
    }),
  );
  expect(hub.view().workspaces[0].portable).toBe(true);
});

it("drops a replaced library before announcing reused workspace IDs", () => {
  const host = new RemoteHost("desktop", "test", undefined, () => {});
  const clear = vi.fn(),
    emit = vi.fn();
  const hub = new Libraries(
    { get: () => undefined, put: () => {}, remove: () => {}, clear },
    emit,
    () => false,
    () => ({}),
  );
  hub.attach(host);
  const first = randomUUID(),
    second = randomUUID();
  for (const id of [first, second]) {
    host.libraryId = id;
    host.onLibrary!({
      id,
      frame: {
        type: "library_snapshot",
        workspaces: [{ id: "w", agents: [], cwd: "/tmp" }],
        projects: [],
        issues: {},
      },
    });
  }
  expect(clear).toHaveBeenCalledWith("desktop/" + first);
  expect(emit.mock.calls.map(([f]) => (f as { type: string }).type)).toEqual([
    "workspace_created",
    "workspace_deleted",
    "workspace_created",
  ]);
});

class Wire extends EventEmitter {
  peer?: Wire;
  sent: string[] = [];
  drop = false;
  send(text: string) {
    this.sent.push(text);
    if (!this.drop) queueMicrotask(() => this.peer?.emit("message", Buffer.from(text)));
  }
  terminate() {}
}
const pair = () => {
  const a = new Wire(),
    b = new Wire();
  a.peer = b;
  b.peer = a;
  return { a, b };
};

it("subscribes again when an unacknowledged snapshot replays before the new device settings", async () => {
  const host = new RemoteHost("desktop", "test", undefined, () => {});
  const id = randomUUID();
  let subscribed = false;
  let count = 0;
  const catalog = {
    id,
    frame: { type: "library_snapshot", workspaces: [], projects: [], issues: {} },
  };
  const settings = { library: id, accounts: [], defaultAccount: null, projects: {}, quota: [] };
  const device = new Channel(
    (method) => {
      if (method === "subscribe_library") {
        count++;
        subscribed = true;
        device.notify("library_event", catalog);
      }
      if (method === "library" && !subscribed) throw Error("Library unavailable");
      return "ok";
    },
    (online) => {
      subscribed = false;
      if (online) device.notify("settings", settings);
    },
  );
  host.onLibrary = () => true;
  const open = async () => {
    const { a, b } = pair();
    host.channel.attach(a);
    device.attach(b);
    await vi.waitFor(() => expect(host.connected).toBe(true), { interval: 10 });
    return b;
  };
  const first = await open();
  expect(count).toBe(1);
  first.drop = true;
  device.notify("library_event", catalog);
  device.disconnect();
  host.channel.disconnect();
  await open();
  await expect(host.request("library", {})).resolves.toBe("ok");
  expect(count).toBe(2);
  device.close();
  host.channel.close();
});

it("a failed close handshake cannot leave the UI showing an offline device as online", () => {
  const changes: boolean[] = [];
  const c = new Channel(
    () => {},
    (online) => changes.push(online),
  );
  const w = new Wire();
  c.attach(w);
  w.emit("message", Buffer.from(JSON.stringify({ epoch: randomUUID(), received: 0 })));
  expect(changes).toEqual([true]);
  w.terminate = () => {
    throw Error("Already closed");
  };
  expect(() => w.emit("close")).not.toThrow();
  expect(changes).toEqual([true, false]);
});
