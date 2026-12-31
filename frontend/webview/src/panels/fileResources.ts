import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useStableRows } from "../core/controllers/useStableRows";
import type { Workspace } from "../state/useServer";
import { reconcile } from "../state/reconcile";

export type Resource<T> =
  { value: T } | { error: string; path?: string; status?: number; candidates?: string[] };

export interface TreeHandle {
  hasExpanded(): boolean;
  collapseAll(): void;
  expandAll(): void;
}

export function useTreeRevision(
  workspace: Workspace | undefined,
  connection: number,
  manual: number,
  siblings?: Workspace[],
) {
  const members = workspace
    ? (siblings
        ?.filter(
          (w) =>
            w.hostId === workspace.hostId &&
            w.cwd === workspace.cwd &&
            w.archivedAt == null &&
            !w.task,
        )
        .sort((a, b) => a.id.localeCompare(b.id)) ?? [workspace])
    : [];
  const sessions = useStableRows(
    members.map(({ id, cwd, git, lastMessageAt, agents, messages }) => ({
      id,
      cwd,
      // FolderScanner broadcasts the same Git result once per workspace.
      git: id === workspace?.id ? git : undefined,
      lastMessageAt,
      running: agents
        .filter((agent) => agent.busy || agent.state === "working")
        .map((agent) => agent.id),
      status: messages.at(-1)?.status,
    })),
    (old, next) => reconcile(old, next) === old,
  );
  return useMemo(() => ({ connection, manual, sessions }), [connection, manual, sessions]);
}

export type TreeRevision =
  | number
  | ReturnType<typeof useTreeRevision>
  | {
      externalRevision?: TreeRevision;
      uploads: number;
      dirty?: number;
    };

export async function getResource<T>(url: string, signal: AbortSignal): Promise<Resource<T>> {
  let status: number | undefined;
  try {
    const response = await fetch(url, { signal });
    status = response.status;
    const body = (await response.json()) as T & {
      error?: string;
      path?: string;
      candidates?: unknown;
    };
    const candidates = Array.isArray(body.candidates)
      ? body.candidates.filter(
          (item): item is string => typeof item === "string" && item.length > 0,
        )
      : undefined;
    return response.ok
      ? { value: body }
      : {
          error: body.error ?? response.statusText,
          path: body.path,
          status: response.status,
          ...(candidates?.length ? { candidates } : {}),
        };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), status };
  }
}

export function mergeResource<T>(
  previous: Resource<T> | undefined,
  incoming: Resource<T>,
  merge: (previous: T, incoming: T) => T = reconcile,
): Resource<T> {
  if (!previous || "error" in previous) return incoming;
  if ("error" in incoming) {
    return incoming.status === 401 || incoming.status === 403 || incoming.status === 404
      ? incoming
      : previous;
  }
  const value = merge(previous.value, incoming.value);
  return previous.value === value ? previous : { value };
}

type Preview<T> = { url: string; revision?: TreeRevision; result: Resource<T> };
export type Snapshot<T> = { current?: Preview<T> };

export function usePreviewResource<T>(
  url: string,
  revision: TreeRevision = 0,
  snapshot?: Snapshot<T>,
) {
  const [local] = useState<Snapshot<T>>({});
  const cache = snapshot ?? local;
  const [settled, setSettled] = useState<{ entry: Preview<T>; revision: TreeRevision }>();
  const entry = cache.current;
  const result = entry?.url === url ? entry.result : undefined;
  // Only a successful read of this revision authorizes quoting the cached selection.
  const verified =
    !!result &&
    "value" in result &&
    entry?.revision !== undefined &&
    reconcile(entry.revision, revision) === entry.revision;
  const failed =
    !verified && !!result && settled?.entry === entry && settled?.revision === revision;
  useLayoutEffect(() => {
    if (verified || failed) return;
    const controller = new AbortController();
    void getResource<T>(url, controller.signal).then((incoming) => {
      if (controller.signal.aborted || cache.current !== entry) return;
      const next = {
        url,
        revision: "value" in incoming ? revision : undefined,
        result: mergeResource(result, incoming),
      };
      cache.current = next;
      setSettled({ entry: next, revision });
    });
    return () => controller.abort();
  }, [url, revision, cache, entry, result, verified, failed]);
  return {
    result,
    verified,
    retry: failed && "value" in result ? () => setSettled(undefined) : undefined,
  };
}

export function useResource<T>(
  url: string | undefined,
  revision: TreeRevision = 0,
  {
    online = true,
    cache,
    merge,
  }: {
    online?: boolean;
    cache?: Map<string, Resource<T>>;
    merge?: (previous: T, incoming: T) => T;
  } = {},
) {
  const [state, setState] = useState<{ url: string; result: Resource<T> }>();
  useEffect(() => {
    if (!url || !online) return;
    const controller = new AbortController();
    void getResource<T>(url, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (cache) cache.set(url, mergeResource(cache.get(url), result, merge));
      setState((prev) => {
        const next =
          cache?.get(url) ??
          mergeResource(prev?.url === url ? prev.result : undefined, result, merge);
        return prev?.url === url && prev.result === next ? prev : { url, result: next };
      });
    });
    return () => controller.abort();
  }, [url, revision, online, cache, merge]);
  return url ? (cache?.get(url) ?? (state?.url === url ? state.result : undefined)) : undefined;
}

export const fileUrl = (query: string, path: string, raw = false) =>
  `api/file${raw ? "/raw" : ""}?${query}&path=${encodeURIComponent(path)}`;

export const gitUrl = (query: string, dir: string) =>
  `api/diff?${query}&dir=${encodeURIComponent(dir)}`;

export function joinPath(dir: string, name: string) {
  if (dir === ".") return name;
  let end = dir.length;
  while (end > 0 && dir[end - 1] === "/") end--;
  return [dir.slice(0, end), name].join("/");
}
