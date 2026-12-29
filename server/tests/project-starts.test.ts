import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerCore } from "../core/center";
import { SETTLE_MS, START_SPACING_MS } from "../core/project/manager";
import { RemoteHost } from "../core/remote";
import { FakeHost } from "./fakes";
import { setupProjects } from "./projectHarness";

const claude = "claude-opus-5-5";
const codex = "gpt-6.3-astra";

describe("project start spacing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts six workers across two devices in three waves, preserving order per backend", async () => {
    const { host, registry, create, call, workers, session } = setupProjects();
    const linux = new FakeHost();
    Object.defineProperty(linux, "id", { value: "linux" });
    registry.register(linux);
    host.devices = () => [registry.get("local")!.getInfo(), linux.getInfo()];
    const remote = {
      connected: true,
      request<T>(method: string) {
        if (method !== "resolve") throw Error("Unexpected request");
        return Promise.resolve({ cwd: "/home/build" } as T);
      },
    };
    host.remote = (id) => (id === linux.id ? remote : undefined);
    const { lead } = create("demo");
    const batch = [
      ["local", claude],
      ["linux", codex],
      ["linux", "claude-fable-5-2"],
      ["local", "gpt-6.2-sol"],
      ["local", claude],
      ["linux", codex],
    ];
    const start = Date.now();
    for (const [i, [device, model]] of batch.entries()) {
      await call(lead, "start_session", {
        title: `Worker ${i}`,
        task: `Run ${i}`,
        ...(device === "linux" ? { host_id: device, cwd: "/home/build" } : { cwd: "wt" }),
        model,
      });
    }
    const team = workers();
    expect(team.map((w) => [w.hostId, w.resolveAgent()!.info.model])).toEqual(batch);
    const sentAt: number[] = [];
    function recordStarts() {
      team.forEach((w, i) => {
        if (session(w).sent.length) sentAt[i] ??= Date.now() - start;
      });
    }
    recordStarts();
    for (let i = 1; i < batch.length; ++i) {
      await vi.advanceTimersByTimeAsync(START_SPACING_MS - 1);
      recordStarts();
      await vi.advanceTimersByTimeAsync(1);
      recordStarts();
    }
    expect(sentAt).toEqual([0, 0, 15000, 15000, 30000, 30000]);
    for (const w of team) expect(session(w).sent).toHaveLength(1);
  });

  it("spaces aliases across projects and treats unknown backends as sharing every quota", () => {
    const { create, manager } = setupProjects();
    const { lead } = create("one");
    const second = create("two").lead;
    const main = lead.resolveAgent()!;
    main.info.account = "home";
    const alias = second.addAgent("Other", "custom", "", "", { backend: "claude" }, "work");
    const independent = second.addAgent("Codex", "custom", "", "", { backend: "codex" });
    const legacy = second.addAgent("Legacy", codex, "", "", {});
    const unknown = second.resolveAgent(legacy.id)!;
    const cx = second.resolveAgent(independent.id);
    expect(manager.takeStartSlot(0, main)).toBe(0);
    expect(manager.takeStartSlot(0, second.resolveAgent(alias.id))).toBe(15000);
    expect(manager.takeStartSlot(0, cx)).toBe(0);
    expect(manager.takeStartSlot(0, unknown)).toBe(30000);
    expect(manager.takeStartSlot(0, cx)).toBe(15000);
    expect(manager.takeStartSlot(0, cx)).toBe(45000);
    expect(manager.takeStartSlot(0, main)).toBe(45000);
    Object.assign(unknown.session.getState().config, { backend: "unrecognized" });
    expect(manager.takeStartSlot(0, unknown)).toBe(60000);
  });

  it("wakes an idle worker independently and keeps queued follow-ups in order", async () => {
    const { create, call, workers, session, endTurn } = setupProjects();
    const { lead } = create("demo");
    for (const model of [claude, codex]) {
      await call(lead, "start_session", { title: model, cwd: "wt", task: "Check", model });
    }
    const [first, second] = workers();
    endTurn(first);
    endTurn(second);
    await vi.advanceTimersByTimeAsync(START_SPACING_MS);
    await call(lead, "start_session", { title: "Busy", cwd: "wt", task: "Check", model: claude });
    const send = (session_id: string, message: string) =>
      call(lead, "message_session", { session_id, message });
    await send(first.id, "One");
    await send(first.id, "Two");
    await send(second.id, "Review");
    expect(session(first).sent).toHaveLength(1);
    expect(session(second).sent.at(-1)).toContain("Review");
    await vi.advanceTimersByTimeAsync(START_SPACING_MS);
    expect(session(first).sent.at(-1)).toContain("One");
    endTurn(first);
    await vi.advanceTimersByTimeAsync(1);
    expect(session(first).sent.at(-1)).toContain("Two");
  });

  it("fills gaps before future retries and reclaims expired slots", () => {
    const { create, manager } = setupProjects();
    const { lead } = create("demo");
    const main = lead.resolveAgent();
    const other = lead.addAgent("Codex", codex, "", "", { backend: "codex" });
    const cx = lead.resolveAgent(other.id);
    expect(manager.takeStartSlot(60000, main)).toBe(60000);
    expect(manager.takeStartSlot(50000, cx)).toBe(50000);
    expect(manager.takeStartSlot(45000, main)).toBe(45000);
    expect(manager.takeStartSlot(50000, main)).toBe(75000);
    expect(manager.takeStartSlot(0, main)).toBe(0);
    vi.advanceTimersByTime(15000);
    expect(manager.takeStartSlot(0, main)).toBe(0);
    expect(manager.takeStartSlot(0)).toBe(15000);
  });

  it("keeps the quiet period and lets an interrupted worker resume while another backend waits", async () => {
    const { create, manager, call, workers, session, restart } = setupProjects();
    const { lead } = create("demo");
    for (const model of [claude, codex]) {
      await call(lead, "start_session", { title: model, cwd: "wt", task: "Check", model });
    }
    const team = workers().map((w) => {
      w.abortAll("restart");
      return restart(w);
    });
    const sent = () => team.map((w) => session(w).sent.length);
    manager.recheckWorkers();
    // Another Claude turn is already due when both checks run.
    expect(manager.takeStartSlot(SETTLE_MS, lead.resolveAgent())).toBe(SETTLE_MS);
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(sent()).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(START_SPACING_MS);
    expect(sent()).toEqual([1, 1]);
  });

  it("resumes pending agents by backend once per connection and skips spacing for started sessions", () => {
    const { create, manager, workspaces } = setupProjects();
    const { lead } = create("demo");
    const cx = lead.addAgent("Codex", codex, "", "", { backend: "codex" });
    const started = lead.addAgent("Started", claude, "", "", { backend: "claude" });
    const same = lead.addAgent("Another", claude, "", "", { backend: "claude" });
    for (const entry of lead.agents.values()) entry.retryPending = true;
    const host = new RemoteHost(lead.hostId, "Device", undefined, () => {});
    vi.spyOn(host, "connected", "get").mockReturnValue(true);
    vi.spyOn(host, "hasStarted").mockImplementation((id) => id === started.id);
    const resume = vi.spyOn(lead, "resumeAfter").mockImplementation(() => {});
    const core = new ServerCore({
      workspaces,
      projects: manager,
      describe: (w) => w.getInfo(),
      publishGit: () => {},
    });
    core.connectionChanged(host);
    core.connectionChanged(host);
    expect(resume.mock.calls).toEqual([
      [lead.resolveAgent()!.info.id, 250],
      [cx.id, 250],
      [started.id, 0],
      [same.id, 15250],
    ]);
  });
});
