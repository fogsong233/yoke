import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RemoteHost } from "../core/remote";
import { Channel } from "yoke-wire/protocol/channel";
import { Libraries } from "../core/libraries";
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

it("reuses legacy portable history offline without replaying stale agent snapshots", async () => {
  const host = new RemoteHost("desktop", "test", undefined, () => {});
  const cache = new Map<string, { tag: string; data: string }>();
  const hub = new Libraries(
    {
      get: (_, key) => cache.get(key),
      put: (_, key, tag, data) => {
        cache.set(key, { tag, data });
      },
      remove: (_, key) => {
        cache.delete(key);
      },
      clear: () => cache.clear(),
    },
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
  const online = vi.spyOn(host, "connected", "get").mockReturnValue(false);
  const key = JSON.stringify(["load_messages", "w", null, null, null, 25]);
  const page = {
    type: "workspace_messages",
    workspaceId: "w",
    messages: [{ id: "msg", content: "cached" }],
  };
  const cached = (payload: unknown) => {
    const data = JSON.stringify(payload);
    return { data, tag: createHash("sha256").update(data).digest("hex") };
  };
  cache.set(key, cached(page));
  const request = { type: "load_messages", workspaceId: "w", limit: 25, includeAgents: true };
  const reply = vi.fn();
  await hub.route(request, reply);
  expect(reply).toHaveBeenCalledWith(page);
  online.mockReturnValue(true);
  const agents = [{ id: "a", model: "live" }];
  vi.spyOn(host, "request").mockResolvedValue(cached({ ...page, agents }));
  await hub.route(request, reply);
  expect(reply).toHaveBeenLastCalledWith({ ...page, agents });
  online.mockReturnValue(false);
  await hub.route(request, reply);
  expect(reply).toHaveBeenLastCalledWith(page);
  expect(cache.get(key)).toEqual(cached(page));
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

it("relays plugin events only for workspaces and projects owned by the publishing library", () => {
  const emit = vi.fn<(event: { type: string; [key: string]: unknown }) => void>();
  const hub = new Libraries(
    { get: () => undefined, put: () => {}, remove: () => {}, clear: () => {} },
    emit,
    () => false,
    () => ({}),
  );
  const attach = (name: string) => {
    const host = new RemoteHost(name, name, undefined, () => {});
    hub.attach(host);
    vi.spyOn(host, "connected", "get").mockReturnValue(true);
    const id = (host.libraryId = randomUUID());
    const publish = (frame: object) => host.onLibrary!({ id, frame });
    publish({
      type: "library_snapshot",
      workspaces: [
        { id: "w-" + name, agents: [], cwd: "/tmp", projectLink: { projectId: "p-" + name } },
      ],
      projects: [{ id: "p-" + name, root: "/tmp", leadWorkspaceId: "w-" + name }],
      issues: {},
    });
    return publish;
  };
  const first = attach("first");
  const second = attach("second");
  emit.mockClear();
  const project = { type: "plugin_changed", projectId: "p-first" };
  const binding = { type: "plugin_changed", workspaceId: "w-first" };
  const patch = {
    type: "widget_patch",
    workspaceId: "w-first",
    actionId: randomUUID(),
    widget: {
      id: "view:counter",
      hash: "a".repeat(64),
      revision: 1,
      ui: { kind: "web_app", viewId: "counter", actions: [], data: { count: 1 } },
    },
  };
  second(project);
  second(binding);
  second(patch);
  expect(emit).not.toHaveBeenCalled();
  first(project);
  first(binding);
  first(patch);
  expect(emit.mock.calls.map(([event]) => event)).toEqual([project, binding, patch]);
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
