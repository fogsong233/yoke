import { useCallback, useMemo, useRef, useState } from "react";
import type { Navigation } from "../navigation";
import { useDraftStorage } from "../../state/drafts";
import type { Workspace } from "../../state/useServer";
import { useStableRows } from "./useStableRows";

export type Drafts = ReturnType<typeof useDrafts>;

export function useDrafts(workspaces: Workspace[], nav: Navigation) {
  const activeWsId = nav.route.workspace ?? null;
  const setActiveWsId = useCallback(
    (value: string | null | ((current: string | null) => string | null)) => {
      const route = nav.route;
      const id = typeof value === "function" ? value(route.workspace ?? null) : value;
      if (id === (route.workspace ?? null)) return;
      nav.navigate(
        {
          ...route,
          workspace: id ?? undefined,
          add: undefined,
          panel: undefined,
          file: undefined,
          agents: undefined,
          drawer: undefined,
          sent: undefined,
          message: undefined,
          maximized: undefined,
        },
        "replace",
      );
    },
    [nav],
  );
  const activeWsIdRef = useRef(activeWsId);
  activeWsIdRef.current = activeWsId;
  const [hasInput, setHasInput] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(new Map<string, string>());
  const [sending, setSending] = useState(sendingRef.current);
  const markSending = useCallback((id: string, label?: string) => {
    const next = new Map(sendingRef.current);
    if (label) next.set(id, label);
    else next.delete(id);
    sendingRef.current = next;
    setSending(next);
  }, []);
  // Streaming replaces the workspace array without changing membership.
  const ids = useStableRows(workspaces.map((w) => w.id));
  const workspaceIds = useMemo(() => new Set(ids), [ids]);
  const storage = useDraftStorage(activeWsId, workspaceIds);
  return {
    workspaceIds,
    activeWsId,
    setActiveWsId,
    activeWsIdRef,
    ...storage,
    textareaRef,
    hasInput,
    setHasInput,
    sendingRef,
    sending,
    markSending,
  };
}
