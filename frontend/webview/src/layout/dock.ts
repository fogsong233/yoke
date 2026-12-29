import { useEffect, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { readSetting, writeSetting } from "../core/settings";

const pane = z.enum(["files", "sessions"]);
export type Pane = z.infer<typeof pane>;
const config = z.object({
  mode: z.enum(["rows", "columns", "merged"]),
  first: pane,
  active: pane,
  width: z.number().min(196).max(560),
  columns: z.number().min(396).max(850),
  x: z.number().min(0.2).max(0.8),
  y: z.number().min(0.1).max(0.9),
  folded: z.array(z.tuple([z.string(), z.array(pane)])),
  hidden: z.boolean(),
});
type Config = z.infer<typeof config>;
export type Drop = "top" | "right" | "bottom" | "left" | "merge";
export const initial: Config = {
  mode: "rows",
  first: "files",
  active: "files",
  width: 250,
  columns: 474,
  x: 0.5,
  y: 0.52,
  folded: [],
  hidden: false,
};
const key = "studio.dock";
export const other = (p: Pane): Pane => (p === "files" ? "sessions" : "files");
export function arrange(current: Config, source: Pane, target: Drop): Config {
  const mode =
    target === "merge" ? "merged" : target === "left" || target === "right" ? "columns" : "rows";
  const first =
    target === "merge"
      ? current.first
      : target === "left" || target === "top"
        ? source
        : other(source);
  return { ...current, mode, first, active: source };
}
export function zone(bounds: DOMRect, x: number, y: number, narrow = false): Drop {
  const horizontal = (x - bounds.left) / bounds.width;
  const vertical = (y - bounds.top) / bounds.height;
  if (y - bounds.top < 36) return "merge";
  if (!narrow && horizontal < 0.23) return "left";
  if (!narrow && horizontal > 0.77) return "right";
  if (vertical > 0.68) return "bottom";
  if (vertical < 0.32) return "top";
  return "merge";
}
function load() {
  try {
    return config.parse(JSON.parse(readSetting(key) ?? "null"));
  } catch {
    return initial;
  }
}
const media = "(width < 900px)";
function subscribe(listener: () => void) {
  const query = window.matchMedia?.(media);
  query?.addEventListener?.("change", listener);
  return () => query?.removeEventListener?.("change", listener);
}
export function useDock(scope: string) {
  const narrow = useSyncExternalStore(subscribe, () => window.matchMedia?.(media).matches ?? false);
  const [config, set] = useState(load);
  const [index, showIndex] = useState(false);
  const [files, showFiles] = useState<"files" | "changes">("files");
  const [queries, setQueries] = useState<Map<string, Partial<Record<Pane, string>>>>(
    () => new Map(),
  );
  const folded = new Map(config.folded).get(scope) ?? [];
  const columns = config.mode === "columns" && !index && !narrow && folded.length < 2;
  const queriesHere = queries.get(scope) ?? {};
  function patch(change: Partial<Config>) {
    set((value) => {
      const next = { ...value, ...change };
      return {
        ...next,
        width: Math.max(196, Math.min(560, next.width)),
        columns: Math.max(396, Math.min(850, next.columns)),
        x: Math.max(0.2, Math.min(0.8, next.x)),
        y: Math.max(0.1, Math.min(0.9, next.y)),
      };
    });
  }
  function update(
    change: (current: Config, closed: Pane[]) => { next: Pane[]; config?: Partial<Config> },
  ) {
    set((current) => {
      const folds = new Map(current.folded);
      const result = change(current, folds.get(scope) ?? []);
      if (result.next.length) folds.set(scope, result.next);
      else folds.delete(scope);
      return { ...current, ...result.config, folded: [...folds] };
    });
  }
  function select(pane: Pane, show = false) {
    update((current, closed) => ({
      next: current.mode === "merged" ? [] : closed.filter((p) => p !== pane),
      config: { active: pane, ...(show && { hidden: false }) },
    }));
  }
  function reveal(mode: "files" | "changes") {
    showFiles(mode);
    showIndex(false);
    select("files", true);
  }
  useEffect(() => {
    writeSetting(key, JSON.stringify(config));
  }, [config]);
  return {
    config,
    narrow,
    columns,
    index,
    showIndex,
    files,
    showFiles,
    reveal,
    folded,
    patch,
    width: columns ? config.columns : config.width,
    queries: queriesHere,
    filter: (pane: Pane, value?: string) =>
      setQueries((current) =>
        new Map(current).set(scope, { ...current.get(scope), [pane]: value }),
      ),
    place: (pane: Pane, drop: Drop) =>
      update((current) => ({ next: [], config: arrange(current, pane, drop) })),
    toggle: (pane: Pane) =>
      update((current, closed) => ({
        next:
          current.mode === "merged"
            ? closed.includes(pane)
              ? []
              : ["files", "sessions"]
            : closed.includes(pane)
              ? closed.filter((p) => p !== pane)
              : [...closed, pane],
      })),
    select,
  };
}
export type Dock = ReturnType<typeof useDock>;
