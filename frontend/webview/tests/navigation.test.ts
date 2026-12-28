import { afterEach, expect, it, vi } from "vitest";
import { Navigation, parseRoute, routeHash, type Route } from "../src/core/navigation";

const cases: Route[] = [
  {},
  { settings: "Node" },
  { settings: "Appearance" },
  { create: true },
  { start: "conversation", startHost: "Desk + 手机/1" },
  { start: "conversation", startHost: "Linux#2", workerProject: "project/1" },
  { board: "project/中文" },
  { workspace: "a ?#" },
  ...(
    [
      { panel: "changes", maximized: true },
      { panel: "files", file: { owner: "b/c", path: "C:\\a ?b#世界.ts", line: 6, endLine: 9 } },
      { panel: "files", file: { path: "/tmp/foo/bar" } },
      { sent: true },
      { drawer: true },
      { add: "w1" },
      { agents: "" },
      { agents: "A/2" },
      { message: "uuid/1" },
      { look: true },
    ] as Route[]
  ).map((r) => ({ ...r, workspace: "w1" })),
];
it.each(cases)("round trips a hash route %j", (route) => {
  expect(parseRoute(routeHash(route))).toEqual(route);
});
it("does not turn invalid URLs into commands or invalid line ranges", () => {
  expect(parseRoute("#/workspace/%FF/files")).toEqual({});
  expect(parseRoute("#/workspace/w/files/a?line=-3&end=5")).toEqual({
    workspace: "w",
    panel: "files",
    file: { path: "a" },
  });
  expect(parseRoute("#/settings/invented")).toEqual({ settings: "General" });
});
let detach: (() => void) | undefined;
afterEach(() => {
  detach?.();
  detach = undefined;
});
function start(link = "#/workspace/a") {
  history.replaceState(null, "", link);
  const nav = new Navigation();
  detach = nav.attach();
  return nav;
}
function pop(action: () => void) {
  return new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    action();
  });
}
it("backs out of a deep link, goes forward, and restores it after reload", async () => {
  const nav = start("#/workspace/a/files/dir/report.md?line=15");
  await pop(() => history.back());
  expect(nav.route).toEqual({ workspace: "a" });
  await pop(() => history.forward());
  expect(nav.route.file).toEqual({ path: "dir/report.md", line: 15 });
  expect(new Navigation().route).toEqual(nav.route);
});
it("retains the route under a sheet, and honors a cancelled discard", async () => {
  const nav = start();
  nav.patch({ drawer: true });
  nav.patch({ settings: "General" });
  nav.patch({ settings: "Appearance" }, "replace");
  const allow = vi.fn(() => false);
  const remove = nav.guard(allow);
  await pop(() => history.back());
  expect(location.hash).toBe("#/settings/appearance");
  expect(allow).toHaveBeenCalledOnce();
  remove();
  await pop(() => history.back());
  expect(nav.route).toEqual({ workspace: "a", drawer: true });
  await pop(() => history.back());
  expect(location.hash).toBe("#/workspace/a");
});
it("does not lose a new view opened before a close has popped", async () => {
  const nav = start();
  nav.patch({ agents: "agent" });
  await pop(() => {
    nav.patch({ agents: undefined }, "close");
    nav.patch({ panel: "changes" });
  });
  expect(location.hash).toBe("#/workspace/a/changes");
  expect(nav.route.panel).toBe("changes");
  await pop(() => history.back());
  expect(nav.route).toEqual({ workspace: "a" });
});
it("only dismisses the top temporary layer, without changing the address", async () => {
  const nav = start();
  nav.patch({ drawer: true });
  const dismiss = vi.fn(),
    inner = vi.fn();
  const release = nav.overlay(dismiss);
  nav.overlay(inner);
  await pop(() => history.back());
  expect(inner).toHaveBeenCalledOnce();
  expect(dismiss).not.toHaveBeenCalled();
  expect(location.hash).toBe("#/workspace/a/drawer");
  await pop(release);
  expect(dismiss).not.toHaveBeenCalled();
  await pop(() => history.back());
  expect(location.hash).toBe("#/workspace/a");
});
it.each([false, true])(
  "closes a device preview without leaving Devices in history (drawer %s)",
  async (drawer) => {
    const nav = start();
    nav.patch({ workspace: "b" });
    if (drawer) nav.patch({ drawer: true });
    nav.patch({ devices: true });
    const release = nav.overlay(vi.fn());
    nav.patch({ devices: undefined }, "close");
    if (drawer) nav.patch({ drawer: undefined }, "close");
    release();
    await vi.waitFor(() => expect(location.hash).toBe("#/workspace/b"));
    await pop(() => history.back());
    expect(nav.route).toEqual({ workspace: "a" });
  },
);

it("keeps the chat under a panel opened immediately after closing the preview and drawer", async () => {
  const nav = start();
  nav.patch({ drawer: true });
  nav.patch({ devices: true });
  const release = nav.overlay(vi.fn());
  nav.patch({ devices: undefined }, "close");
  nav.patch({ drawer: undefined }, "close");
  release();
  nav.patch({ agents: "alice" });
  await vi.waitFor(() => expect(location.hash).toBe("#/workspace/a/agents/alice"));
  await pop(() => history.back());
  expect(location.hash).toBe("#/workspace/a");
});

it("accepts an external hash change without replacing the app", async () => {
  const nav = start();
  await pop(() => {
    location.hash = "#/workspace/b/sent";
  });
  expect(nav.route).toEqual({ workspace: "b", sent: true });
});
