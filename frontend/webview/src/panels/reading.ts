import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import type { Group } from "../layout/model";
import type { Workspace } from "../state/useServer";
import type { FileDiff } from "./ChangesView";
import type { Snapshot } from "./fileResources";
import type { FileView } from "./FilesPanel";
import type { PickedLines } from "./selection";

type Page = "source" | "markdown" | "unified" | "split";
type Reading = {
  owner: string;
  cwd: string;
  hostId: string;
  line?: number;
  endLine?: number;
  file: Snapshot<FileView>;
  diff: Snapshot<FileDiff>;
  source?: boolean;
  wrap?: boolean;
  split?: boolean;
  positions: Partial<Record<Page, { top: number; left: number }>>;
  selection?: { content: string; lines: PickedLines; anchor?: number; range?: [number, number] };
};

export const ReadingContext = createContext<Reading | undefined>(undefined);

function invalidate<T>(snapshot: Snapshot<T>) {
  const saved = snapshot.current;
  if (saved?.revision !== undefined) snapshot.current = { ...saved, revision: undefined };
}

export function invalidateReading(reading?: Reading) {
  if (!reading) return;
  invalidate(reading.file);
  invalidate(reading.diff);
}

// Only retain loaded data for open tabs. Project and agent layouts reuse numeric
// tab ids, so the scope must be part of the key. Contents never enter layout storage.
export function useReadings(
  scope: string,
  panes: Group[],
  workspaces: Workspace[],
  project = scope,
) {
  const [scopes] = useState(() => new Map<string, Map<string, Reading>>());
  const owners = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);
  const readings = useMemo(() => {
    const next = new Map<string, Reading>();
    for (const tab of panes.flatMap((pane) => pane.tabs)) {
      if (tab.kind !== "file" && tab.kind !== "diff") continue;
      const owner = owners.get(tab.owner);
      if (!owner) continue;
      const { hostId, cwd } = owner;
      const { line, endLine } = tab.kind === "file" ? tab.ref : {};
      const last = scopes.get(scope)?.get(tab.id);
      if (last && last.owner === owner.id && last.cwd === cwd && last.hostId === hostId) {
        next.set(
          tab.id,
          last.line === line && last.endLine === endLine
            ? last
            : {
                owner: owner.id,
                cwd,
                hostId,
                line,
                endLine,
                positions: {},
                file: last.file,
                diff: last.diff,
              },
        );
      } else {
        next.set(tab.id, {
          owner: owner.id,
          cwd,
          hostId,
          line,
          endLine,
          positions: {},
          file: {},
          diff: {},
        });
      }
    }
    return next;
  }, [owners, panes, scope, scopes]);
  useLayoutEffect(() => {
    // A project visit spans both Workspace and Agent perspectives.
    return () => {
      for (const entries of scopes.values())
        for (const record of entries.values()) invalidateReading(record);
    };
  }, [project, scopes]);
  useLayoutEffect(() => {
    for (const pane of panes) {
      for (const tab of pane.tabs) {
        if (pane.active === tab.id || (tab.kind !== "file" && tab.kind !== "diff")) continue;
        invalidateReading(readings.get(tab.id));
      }
    }
    scopes.set(scope, readings);
    for (const [key, entries] of scopes) {
      for (const [id, record] of entries) {
        const owner = owners.get(record.owner);
        if (!owner || owner.hostId !== record.hostId || owner.cwd !== record.cwd)
          entries.delete(id);
      }
      if (!entries.size) scopes.delete(key);
    }
  }, [scopes, scope, readings, owners, panes]);
  return readings;
}

export function useReadingScroll(ref: RefObject<HTMLElement | null>, page: Page | undefined) {
  const reading = useContext(ReadingContext);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !reading || !page) return;
    const position = reading.positions[page];
    if (position) {
      el.scrollTop = position.top;
      el.scrollLeft = position.left;
    }
    return () => {
      reading.positions[page] = { top: el.scrollTop, left: el.scrollLeft };
    };
  }, [ref, reading, page]);
}
