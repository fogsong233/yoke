import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FileRef } from "../chat/fileRef";

export const settingsTabs = [
  "General",
  "Node",
  "Appearance",
  "Devices",
  "P2P",
  "Accounts",
  "Providers",
  "Browser",
  "Login",
] as const;
export interface Route {
  workspace?: string;
  panel?: "files" | "changes";
  file?: FileRef & { owner?: string };
  message?: string;
  board?: string;
  settings?: string;
  agents?: string;
  sent?: boolean;
  drawer?: boolean;
  look?: boolean;
  create?: boolean;
  start?: "choose" | "project" | "conversation";
  workerProject?: string;
  startHost?: string;
  devices?: boolean;
  add?: string;
  maximized?: boolean;
}

function sameRoute(a: Route, b: Route) {
  const { file: af, ...restA } = a;
  const { file: bf, ...restB } = b;
  const keys = new Set([...Object.keys(restA), ...Object.keys(restB)] as (keyof typeof restA)[]);
  return (
    [...keys].every((key) => restA[key] === restB[key]) &&
    af?.owner === bf?.owner &&
    af?.path === bf?.path &&
    af?.line === bf?.line &&
    af?.endLine === bf?.endLine
  );
}

const enc = encodeURIComponent;
const encodePath = (s: string) => s.split("/").map(enc).join("/");
export function routeHash(route: Route) {
  const { workspace, settings, board, agents, panel, file } = route;
  if (settings) return "#/settings/" + enc(settings.toLowerCase());
  if (route.start === "conversation") {
    const path = route.workerProject
      ? "#/project/" + enc(route.workerProject) + "/new-worker"
      : "#/start/conversation";
    return route.startHost ? path + "?device=" + enc(route.startHost) : path;
  }
  if (route.start) return route.start === "choose" ? "#/start" : "#/start/" + route.start;
  if (route.create) return "#/new";
  if (route.devices) return "#/devices";
  if (board) return "#/project/" + enc(board) + "/board";
  const root = workspace ? "#/workspace/" + enc(workspace) : "#";
  if (route.look) return root + "/appearance";
  if (route.drawer) return root + "/drawer";
  if (!workspace) return "#/";
  if (route.add) return root + "/add-agent";
  if (agents !== undefined) return root + "/agents" + (agents ? "/" + enc(agents) : "");
  if (route.sent) return root + "/sent";
  if (panel) {
    const query = new URLSearchParams();
    if (panel === "files" && file) {
      if (file.owner && file.owner !== workspace) query.set("owner", file.owner);
      if (file.line) query.set("line", String(file.line));
      if (file.endLine) query.set("end", String(file.endLine));
    }
    if (route.maximized) query.set("max", "1");
    return (
      root +
      "/" +
      panel +
      (panel === "files" && file && file.path !== "." ? "/" + encodePath(file.path) : "") +
      (query.size ? "?" + query.toString() : "")
    );
  }
  if (route.message) return root + "/message/" + enc(route.message);
  return root;
}

export function parseRoute(hash: string): Route {
  if (!hash.startsWith("#/")) return {};
  try {
    const [path, query] = hash.slice(2).split("?");
    const [scope, id, view, ...tail] = path.split("/").map(decodeURIComponent);
    if (scope === "settings")
      return { settings: settingsTabs.find((tab) => tab.toLowerCase() === id) ?? "General" };
    if (scope === "project" && id && view === "board") return { board: id };
    if (
      (scope === "project" && id && view === "new-worker") ||
      (scope === "start" && id === "conversation")
    ) {
      const startHost = new URLSearchParams(query).get("device");
      return {
        start: "conversation",
        ...(scope === "project" && { workerProject: id }),
        ...(startHost && { startHost }),
      };
    }
    if (scope === "start") return { start: id === "project" ? id : "choose" };
    if (scope === "new") return { create: true };
    if (scope === "devices") return { devices: true };
    if (scope === "drawer") return { drawer: true };
    if (scope === "appearance") return { look: true };
    if (scope !== "workspace" || !id) return {};
    const base = { workspace: id };
    if (view === "files" || view === "changes") {
      const params = new URLSearchParams(query);
      const result: Route = { ...base, panel: view };
      if (params.get("max") === "1") result.maximized = true;
      if (view === "files") {
        const file: NonNullable<Route["file"]> = { path: tail.join("/") || "." };
        const owner = params.get("owner");
        if (owner) file.owner = owner;
        const line = Number(params.get("line")),
          end = Number(params.get("end"));
        if (Number.isSafeInteger(line) && line > 0) file.line = line;
        if (file.line && Number.isSafeInteger(end) && end >= line) file.endLine = end;
        result.file = file;
      }
      return result;
    }
    switch (view) {
      case "agents":
        return { ...base, agents: tail[0] ?? "" };
      case "add-agent":
        return { ...base, add: id };
      case "sent":
        return { ...base, sent: true };
      case "appearance":
        return { ...base, look: true };
      case "drawer":
        return { ...base, drawer: true };
      case "message":
        return tail[0] ? { ...base, message: tail[0] } : base;
      default:
        return base;
    }
  } catch {
    return {};
  }
}

type Entry = { route: Route; parent?: string; key: number };
type Blocker = (next: Route) => boolean;
const readEntry = (): Entry | undefined => {
  const entry = (history.state as { agentTeam?: Entry } | null)?.agentTeam;
  try {
    if (
      entry &&
      Number.isSafeInteger(entry.key) &&
      entry.route &&
      typeof entry.route === "object" &&
      routeHash(entry.route) === location.hash
    )
      return entry;
  } catch {
    return undefined;
  }
  return undefined;
};
export class Navigation {
  private listeners = new Set<() => void>();
  private guards = new Set<Blocker>();
  // history.back() is asynchronous. A newly opened layer must be written after the pop.
  private pending?: Entry;
  private overlays = new Map<number, { dismiss: () => void; parent?: string }>();
  private queue: Array<() => void> = [];
  private seq = Date.now();
  private entry: Entry;
  private generation = 0;
  readonly positions = new Map<string, number>();
  readonly filters = new Map<number, string>();
  readonly searches = new Map<number, string>();
  constructor(fallback: string | null = null) {
    const existing = readEntry();
    if (existing) this.seq = Math.max(this.seq, existing.key);
    const route = parseRoute(location.hash);
    if (!route.workspace && fallback) route.workspace = fallback;
    this.entry = existing ?? { route, key: ++this.seq };
  }
  get route() {
    return this.entry.route;
  }
  get revision() {
    return this.generation;
  }
  getSnapshot = () => this.entry;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  guard = (fn: Blocker) => {
    this.guards.add(fn);
    return () => {
      this.guards.delete(fn);
    };
  };
  private notify() {
    this.listeners.forEach((fn) => fn());
  }
  private write(entry: Entry, replace: boolean) {
    const state = { agentTeam: entry };
    if (replace) history.replaceState(state, "", routeHash(entry.route));
    else history.pushState(state, "", routeHash(entry.route));
  }
  private onHistory = (event: Event) => {
    // The preceding popstate may already have started the next history.go().
    if (this.pending && event.type === "hashchange") return;
    const target = readEntry();
    if (this.pending) {
      const closing = this.pending;
      this.pending = undefined;
      const queue = this.queue.splice(0);
      if (target && routeHash(target.route) === routeHash(closing.route)) {
        const restored = { ...target, route: closing.route };
        this.write(restored, true);
        if (this.entry === closing && !this.overlays.has(closing.key)) {
          this.entry = restored;
          this.notify();
        }
      } else if (queue.length === 0) this.restore(target);
      for (const run of queue) run();
      return;
    }
    if (target?.key === this.entry.key && routeHash(this.route) === location.hash) return;
    this.restore(target);
  };
  private restore(target?: Entry) {
    const route = target?.route ?? parseRoute(location.hash);
    if (!target && !route.workspace && this.route.workspace) route.workspace = this.route.workspace;
    for (const guard of this.guards)
      if (!guard(route)) {
        this.write(this.entry, false);
        return;
      }
    const dismiss = this.overlays.get(this.entry.key)?.dismiss;
    this.overlays.delete(this.entry.key);
    if (
      route.panel !== this.route.panel ||
      JSON.stringify(route.file) !== JSON.stringify(this.route.file)
    )
      this.generation++;
    this.entry = target ?? { key: ++this.seq, route };
    if (!target) this.write(this.entry, true);
    dismiss?.();
    this.notify();
  }
  attach = () => {
    if (!readEntry()) {
      const route = this.route;
      const base: Route = { workspace: route.workspace };
      if (routeHash(route) !== routeHash(base)) {
        this.write({ route: base, key: ++this.seq }, true);
        this.entry = { ...this.entry, parent: routeHash(base) };
        this.write(this.entry, false);
      } else this.write(this.entry, true);
    }
    window.addEventListener("popstate", this.onHistory);
    window.addEventListener("hashchange", this.onHistory);
    return () => {
      window.removeEventListener("popstate", this.onHistory);
      window.removeEventListener("hashchange", this.onHistory);
    };
  };
  overlay = (dismiss: () => void) => {
    const base = this.entry;
    const entry = { key: ++this.seq, parent: routeHash(base.route), route: base.route };
    this.overlays.set(entry.key, { dismiss, parent: base.parent });
    this.entry = entry;
    const push = () => this.write(entry, false);
    if (this.pending) this.queue.push(push);
    else push();
    this.notify();
    return () => {
      if (!this.overlays.delete(entry.key) || this.entry !== entry) return;
      this.entry = base;
      const back = () => {
        this.pending = base;
        history.back();
      };
      if (this.pending) this.queue.push(back);
      else back();
      this.notify();
    };
  };
  navigate = (route: Route, mode: "push" | "replace" | "close" = "push") => {
    const hash = routeHash(route);
    const before = routeHash(this.route);
    const same = hash === before;
    if (same && sameRoute(this.route, route)) return;
    const overlay = this.overlays.get(this.entry.key);
    if (overlay) {
      this.overlays.delete(this.entry.key);
      if (mode === "push") mode = "replace";
    }
    const entry = {
      route,
      key: ++this.seq,
      parent: same || mode !== "push" ? this.entry.parent : before,
    };
    this.entry = entry;
    const write = () => {
      if (this.pending) {
        this.queue.push(write);
        return;
      }
      // A transient preview duplicates its owner's hash. A queued close must
      // check the parent reached by the previous pop, not the pending route.
      if (mode === "close" && (overlay ? overlay.parent : readEntry()?.parent) === hash) {
        this.pending = entry;
        history.go(overlay ? -2 : -1);
      } else this.write(entry, same || mode !== "push");
    };
    write();
    this.notify();
  };
  patch = (patch: Partial<Route>, mode?: "push" | "replace" | "close") =>
    this.navigate({ ...this.route, ...patch }, mode);
}
export const NavigationContext = createContext<Navigation | null>(null);
export function useNavigation(fallback: string | null) {
  const [nav] = useState(() => new Navigation(fallback));
  useLayoutEffect(() => nav.attach(), [nav]);
  const { route } = useSyncExternalStore(nav.subscribe, nav.getSnapshot);
  return { nav, route };
}
export function useLeaveGuard(allow: (next: Route) => boolean) {
  const nav = useContext(NavigationContext);
  const ref = useRef(allow);
  ref.current = allow;
  useLayoutEffect(() => nav?.guard((next) => ref.current(next)), [nav]);
}
export function useTransient(onClose: () => void, active = true) {
  const nav = useContext(NavigationContext);
  const ref = useRef(onClose);
  ref.current = onClose;
  useLayoutEffect(() => {
    if (!nav || !active) return;
    let release: (() => void) | undefined;
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) release = nav.overlay(() => ref.current());
    });
    return () => {
      alive = false;
      release?.();
    };
  }, [nav, active]);
}
export function useFlag(nav: Navigation, key: "drawer" | "look" | "create" | "sent" | "devices") {
  return useCallback(
    (value: boolean) => nav.patch({ [key]: value || undefined }, value ? "push" : "close"),
    [nav, key],
  );
}
