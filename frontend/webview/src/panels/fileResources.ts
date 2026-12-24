import { useEffect, useState } from "react";

export type Resource<T> = { value: T } | { error: string; path?: string };

export async function getResource<T>(url: string, signal: AbortSignal): Promise<Resource<T>> {
  const response = await fetch(url, { signal });
  const body = (await response.json()) as T & { error?: string; path?: string };
  return response.ok
    ? { value: body }
    : { error: body.error ?? response.statusText, path: body.path };
}

export function useResource<T>(url: string | undefined, revision: string | number = 0) {
  const [state, setState] = useState<{
    url: string;
    revision: string | number;
    result: Resource<T>;
  }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void getResource<T>(url, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setState({ url, revision, result });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            url,
            revision,
            result: { error: error instanceof Error ? error.message : String(error) },
          });
      },
    );
    return () => controller.abort();
  }, [url, revision]);
  return state?.url === url && state?.revision === revision ? state.result : undefined;
}

export const fileUrl = (query: string, path: string, raw = false) =>
  `api/file${raw ? "/raw" : ""}?${query}&path=${encodeURIComponent(path)}`;

export const gitUrl = (query: string, dir: string) =>
  `api/diff?${query}&dir=${encodeURIComponent(dir)}`;

export function joinPath(dir: string, name: string) {
  return dir === "." ? name : `${dir.replace(/\/+$/, "")}/${name}`;
}
