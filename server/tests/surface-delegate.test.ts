import { expect, it, vi } from "vitest";
import { z } from "zod";
import { serializeTools } from "agent-team-wire/protocol/device";
import type {
  SurfaceAgentMessage,
  SurfaceNodeNotification,
} from "agent-team-wire/protocol/surface";
import { SurfaceRouter } from "../core/surface/router";
import { bindSurfaceAgent } from "../core/surface/delegate";
import { setupProjects } from "./projectHarness";
import { RemoteHost } from "../core/remote";
import { Permissions } from "../core/permissions/service";
import type { PermissionsState } from "agent-team-wire/protocol/permissions";

it("checks the grant id when the same remote session receives another device", async () => {
  const node = new RemoteHost("node", "Node", undefined, () => {});
  try {
    const session = node.createSession("s", { cwd: "/work", backend: "codex" });
    const handler = vi.fn(() => Promise.resolve("ok"));
    const tool = {
      name: "use_surface",
      transient: true,
      grantId: "second",
      shape: {},
      handler,
      description: "View screen",
    };
    session.setPanelTools({ instructions: "", tools: [tool] });
    const ask = (grantId: string) =>
      node.channel["handle"]("surface_tool", { id: "s", name: tool.name, grantId, args: {} });
    expect(() => ask("first")).toThrow(/unavailable/);
    expect(await ask("second")).toBe("ok");
    expect(handler).toHaveBeenCalledTimes(1);
  } finally {
    node.channel.close();
  }
});

function setup(allowed = () => true, confirm?: () => Promise<void>) {
  const h = setupProjects();
  const { lead } = h.create("Demo");
  const session = h.session(lead);
  const router = new SurfaceRouter();
  const events: SurfaceNodeNotification[] = [];
  const target = { hostId: "office", surfaceId: "browser:work" };
  const agent = vi.fn((msg: SurfaceAgentMessage): Promise<unknown> =>
    Promise.resolve(msg.operation.type === "observe" ? { title: "My page" } : { ok: true }),
  );
  const device = router.connectDevice({
    hostId: target.hostId,
    grant: confirm,
    notify: (message) => {
      events.push(message);
    },
    agent,
    snapshot: () => Promise.reject(Error("unexpected")),
    close: () => {},
  });
  const surface = {
    hostId: target.hostId,
    id: target.surfaceId,
    width: 1280,
    height: 720,
    kind: "browser" as const,
    available: true,
    title: "Work",
    agentControl: true,
  };
  device.register(surface, 0);
  const connect = () =>
    router.connectClient({
      canWatch: allowed,
      canControl: (_s, _h, w) => !w,
      delegate: (request) => bindSurfaceAgent(h.workspaces, h.manager, request),
      state: () => {},
    });
  const viewer = connect();
  const watch = {
    type: "surface_watch",
    requestId: crypto.randomUUID(),
    ...target,
    tier: "server",
  };
  const grant = {
    type: "surface_delegate",
    workspaceId: lead.id,
    agentId: [...lead.agents.keys()][0],
    ...target,
    ttlMs: 60000,
  };
  const get = () => session.panelTools?.tools.find((t) => t.name === "use_surface");
  const observe = { operation: { type: "observe" } };
  const click = { operation: { type: "activate", ref: "foo" } };
  return {
    manager: h.manager,
    viewer,
    connect,
    watch,
    grant,
    session,
    lead,
    get,
    observe,
    click,
    agent,
    surface,
    device,
    events,
    router,
    target,
  };
}
it("requires a specific live member and a watched resource, including across devices", async () => {
  const { viewer, watch, grant, get, session, agent, observe, click, events, router } = setup();
  try {
    expect(() => viewer.handle(grant)).toThrow();
    await viewer.handle(watch);
    expect(() => viewer.handle({ ...grant, agentId: "other" })).toThrow();
    expect(() => viewer.handle({ ...grant, surfaceId: "missing" })).toThrow();
    expect(get()).toBeUndefined();
    await viewer.handle(grant);
    const tool = get()!;
    const remote = serializeTools(session.panelTools!).tools.find((t) => t.name === "use_surface")!;
    expect(z.fromJSONSchema(remote.schema).parse(observe)).toEqual(observe);
    await expect(tool.handler(observe)).rejects.toThrow(/permission/);
    session.isRunning = true;
    await expect(tool.handler(click)).rejects.toThrow(/Observe/);
    const state = JSON.parse(await tool.handler(observe)) as { observation: string };
    expect(state).toMatchObject({ result: { title: "My page" } });
    expect(state).not.toHaveProperty("leaseId");
    viewer.disconnect();
    await tool.handler({ ...click, observation: state.observation });
    await expect(tool.handler({ ...click, observation: state.observation })).rejects.toThrow(
      /Observe/,
    );
    expect(agent).toHaveBeenCalledTimes(2);
    session.emit("runState", "idle");
    expect(events.at(-1)?.type).toBe("surface_lease_revoke");
    expect(get()).toBeUndefined();
  } finally {
    router.close();
  }
});
it("hands control back to the same target without reusing observations or an in-flight reply", async () => {
  const { viewer, watch, grant, get, session, agent, observe, click, events, router, target } =
    setup();
  try {
    await viewer.handle(watch);
    await viewer.handle(grant);
    session.isRunning = true;
    const old = get()!;
    const { observation } = JSON.parse(await old.handler(observe)) as { observation: string };
    let resolve!: (value: unknown) => void;
    const promise = new Promise<unknown>((done) => {
      resolve = done;
    });
    const pending = { promise, resolve };
    agent.mockImplementationOnce(() => pending.promise);
    const before = old.handler({ ...click, observation });
    await viewer.handle({ type: "surface_lease_grant", ...target, holder: "human", ttlMs: 60000 });
    pending.resolve({ ok: true });
    await expect(before).rejects.toThrow(/ended/);
    expect(get()).toBeUndefined();
    const human = events.at(-1);
    if (human?.type !== "surface_lease_grant") throw Error("No human lease");
    expect(() => viewer.handle({ ...grant, release: "other" })).toThrow();
    expect(() => viewer.handle({ ...grant, release: human.lease.leaseId })).toThrow(/idle/i);
    session.isRunning = false;
    await viewer.handle({ ...grant, release: human.lease.leaseId });
    session.isRunning = true;
    await expect(old.handler(observe)).rejects.toThrow();
    await expect(get()!.handler({ ...click, observation })).rejects.toThrow(/Observe/);
    await get()!.handler(observe);
  } finally {
    router.close();
  }
});
it("keeps a grant through preview close but invalidates it when the login ends", async () => {
  let valid = true;
  const { viewer, watch, grant, get, session, observe, agent, router } = setup(() => valid);
  try {
    await viewer.handle(watch);
    await viewer.handle(grant);
    session.isRunning = true;
    const captured = get()!;
    viewer.disconnect();
    await captured.handler(observe);
    valid = false;
    await expect(captured.handler(observe)).rejects.toThrow();
    expect(agent).toHaveBeenCalledTimes(1);
    expect(get()).toBeUndefined();
  } finally {
    router.close();
  }
});

it("honors device read-only rules and the user's central stop-all action", async () => {
  const { manager, viewer, watch, grant, get, session, observe, click, agent, router } = setup();
  let state!: PermissionsState;
  const p = new Permissions({
    load: () => null,
    save: () => {},
    changed: (s) => {
      state = s;
    },
  });
  manager.setPermissions(p);
  try {
    p.route(
      {
        type: "permissions_set",
        revision: 0,
        rule: { hostId: grant.hostId, modes: { input: "deny" } },
      },
      () => {},
      () => true,
    );
    await viewer.handle(watch);
    await viewer.handle(grant);
    session.isRunning = true;
    expect(state.active[0]).toMatchObject({ action: "view", hostId: grant.hostId });
    const { observation } = JSON.parse(await get()!.handler(observe)) as { observation: string };
    await expect(get()!.handler({ ...click, observation })).rejects.toThrow(/read-only/);
    expect(agent).toHaveBeenCalledTimes(1);
    p.route(
      { type: "permissions_revoke", id: "all" },
      () => {},
      () => true,
    );
    expect(get()).toBeUndefined();
    expect(state.active).toHaveLength(0);
  } finally {
    router.close();
    p.close();
  }
});

it("cancels a delegation that is still waiting for the phone when all access is revoked", async () => {
  let confirm!: () => void;
  const approval = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const { manager, viewer, watch, grant, get, router, events } = setup(
    () => true,
    () => approval,
  );
  const p = new Permissions({ load: () => null, save: () => {}, changed: () => {} });
  manager.setPermissions(p);
  try {
    await viewer.handle(watch);
    await viewer.handle(grant);
    p.route(
      { type: "permissions_revoke", id: "all" },
      () => {},
      () => true,
    );
    confirm();
    await approval;
    expect(get()).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "surface_lease_revoke" });
  } finally {
    router.close();
    p.close();
  }
});

it("keeps explicit observation-only access even without a device rule", async () => {
  const { viewer, watch, grant, get, session, agent, router, observe, click } = setup();
  try {
    await viewer.handle(watch);
    await viewer.handle({ ...grant, readOnly: true });
    session.isRunning = true;
    const { observation } = JSON.parse(await get()!.handler(observe)) as { observation: string };
    await expect(get()!.handler({ ...click, observation })).rejects.toThrow(/read-only/);
    expect(agent).toHaveBeenCalledTimes(1);
  } finally {
    router.close();
  }
});

it("revokes on disconnect, resize, and agent cancellation", async () => {
  const { viewer, watch, grant, get, session, lead, observe, click, router, device, surface } =
    setup();
  try {
    await viewer.handle(watch);
    await viewer.handle(grant);
    session.isRunning = true;
    const { observation } = JSON.parse(await get()!.handler(observe)) as { observation: string };
    device.register({ ...surface, width: 500 }, 1);
    await expect(get()!.handler({ ...click, observation })).rejects.toThrow(/geometry/);
    lead.abortAgent(grant.agentId);
    expect(get()).toBeUndefined();
    session.isRunning = false;
    await viewer.handle(grant);
    session.emit("deviceOffline");
    expect(get()).toBeUndefined();
    await viewer.handle(grant);
    device.disconnect();
    expect(get()).toBeUndefined();
  } finally {
    router.close();
  }
});
