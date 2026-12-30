import { t as uiText } from "../i18n";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { fileQuery } from "../core/file-target";
import { useStableRows } from "../core/controllers/useStableRows";
import type { Workspace } from "../state/useServer";
import { reconcile, reconcileRows } from "../state/reconcile";
import type { Changes } from "./ChangesView";
import { joinPath, mergeResource, type Resource } from "./fileResources";
import type { FileView } from "./FilesPanel";

type Directory = Extract<FileView, { kind: "dir" }>;

function mergeDirectory(old: Directory, next: Directory) {
  const entries = reconcileRows(old.entries, next.entries, (item) => item.name);
  return reconcile(old, { ...next, entries });
}

class TreeState {
  readonly directories = new Map<string, Resource<Directory>>();
  readonly changes = new Map<string, Resource<Changes>>();
  readonly expanded = new Set<string>();
  readonly compact = new Set<string>();
  readonly folded = new Set<string>();
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.version;
  changed() {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  toggle(group: Set<string>, path: string) {
    if (!group.delete(path)) group.add(path);
    this.changed();
  }

  private forget(path: string) {
    const previous = this.directories.get(path);
    this.directories.delete(path);
    this.expanded.delete(path);
    this.compact.delete(path);
    if (previous && "value" in previous)
      for (const child of previous.value.entries)
        if (child.dir) this.forget(joinPath(path, child.name));
  }

  folder(path: string, result: Resource<FileView>, compact: boolean) {
    const previous = this.directories.get(path);
    const next = mergeResource<Directory>(
      previous,
      "error" in result
        ? result
        : result.value.kind === "dir"
          ? { value: result.value }
          : { error: uiText("folderUnavailable"), status: 404 },
      mergeDirectory,
    );
    if (previous === next) return;
    // Do not resurrect old descendants if a removed or denied folder later returns.
    if (previous && "value" in previous && ("error" in next || !next.value.truncated)) {
      const present = new Set(
        "value" in next ? next.value.entries.filter((e) => e.dir).map((e) => e.name) : [],
      );
      for (const entry of previous.value.entries)
        if (entry.dir && !present.has(entry.name)) this.forget(joinPath(path, entry.name));
    }
    this.directories.set(path, next);
    if (compact && "value" in next && this.expanded.has(path)) {
      const { entries, truncated } = next.value;
      if (!truncated && entries.length === 1 && entries[0].dir) {
        // Never compact away a row that was already visible when a sibling disappears.
        if (!previous || "error" in previous) this.compact.add(path);
        if (this.compact.has(path)) this.expanded.add(joinPath(path, entries[0].name));
      } else this.compact.delete(path);
    }
    this.changed();
  }
}

type Store = Map<string, Map<string, TreeState>>;
const Context = createContext<Store | null>(null);
interface DeviceFold {
  project?: string;
  workspace?: string;
  host: string;
  panel: "files" | "changes";
}
function useDeviceState() {
  const [folded, setFolded] = useState<DeviceFold[]>([]);
  return useMemo(() => ({ folded, setFolded }), [folded]);
}
const Folds = createContext<ReturnType<typeof useDeviceState> | null>(null);

export function useDeviceFolds(
  project: string | undefined,
  selected: string | null | undefined,
  panel: DeviceFold["panel"] = "files",
) {
  const state = useContext(Folds);
  if (!state) throw new Error("Device groups require TreeProvider");
  const { folded, setFolded } = state;
  const workspace = project ? undefined : (selected ?? undefined);
  const matches = (host: string) => (f: DeviceFold) =>
    f.panel === panel && f.project === project && f.workspace === workspace && f.host === host;
  return {
    collapsed: (host: string) => folded.some(matches(host)),
    toggle(host: string) {
      const match = matches(host);
      setFolded((rows) =>
        rows.some(match)
          ? rows.filter((row) => !match(row))
          : [...rows, { project, workspace, host, panel }],
      );
    },
  };
}

export function TreeProvider({
  children,
  workspaces,
}: {
  children: ReactNode;
  workspaces?: Workspace[];
}) {
  const [store] = useState<Store>(() => new Map());
  const folds = useDeviceState();
  const active = useStableRows(
    workspaces?.filter((w) => w.archivedAt == null).map((w) => w.id) ?? [],
  );
  const prune = !!workspaces;
  useEffect(() => {
    if (!prune) return;
    const live = new Set(active.map(fileQuery));
    for (const query of store.keys()) if (!live.has(query)) store.delete(query);
  }, [active, prune, store]);
  return (
    <Context.Provider value={store}>
      <Folds.Provider value={folds}>{children}</Folds.Provider>
    </Context.Provider>
  );
}

export function useTreeState(query: string, root: string) {
  const context = useContext(Context);
  const [local] = useState<Store>(() => new Map());
  const store = context ?? local;
  let roots = store.get(query);
  if (!roots) store.set(query, (roots = new Map<string, TreeState>()));
  let tree = roots.get(root);
  if (!tree) roots.set(root, (tree = new TreeState()));
  useSyncExternalStore(tree.subscribe, tree.snapshot);
  return tree;
}
