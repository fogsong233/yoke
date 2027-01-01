import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  FingerprintProgress,
  FingerprintSyncOutcome,
  FingerprintTarget,
  FingerprintUpdate,
  ProbeOutcome,
  UsagePeriod,
  UsageScope,
} from "yoke-wire/protocol/usage";
import type { UsageClient } from "../state/usage-client";

export function useUsageLedger(
  client: UsageClient,
  scope: UsageScope | undefined,
  window: UsagePeriod,
) {
  const available = useSyncExternalStore(client.subscribe, client.connected);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const kind = scope?.kind;
  const workspaceId = scope?.kind === "session" ? scope.workspaceId : undefined;
  const agentId = scope?.kind === "session" ? scope.agentId : undefined;
  const projectId = scope?.kind === "project" ? scope.projectId : undefined;
  const key = JSON.stringify([kind, workspaceId, agentId, projectId, window]);
  type Data = Awaited<ReturnType<UsageClient["query"]>>;
  const [value, setValue] = useState<{ key: string; result: Data }>();
  useEffect(() => {
    if (!available || !kind) return;
    const filter: UsageScope | undefined =
      kind === "all"
        ? { kind }
        : kind === "session" && workspaceId
          ? { kind, workspaceId, agentId }
          : kind === "project" && projectId
            ? { kind, projectId }
            : undefined;
    if (!filter) return;
    const controller = new AbortController();
    let generation = 0;
    const send = () => {
      const request = ++generation;
      if (!controller.signal.aborted)
        void client.query(filter, window, controller.signal).then((result) => {
          if (!controller.signal.aborted && request === generation) setValue({ key, result });
        });
    };
    send();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = client.subscribeUsage((update) => {
      if (
        update &&
        kind === "session" &&
        (update.workspaceId !== workspaceId || (agentId && update.agentId !== agentId))
      )
        return;
      clearTimeout(timer);
      timer = setTimeout(send, 250);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, available, revision, key, kind, workspaceId, agentId, projectId, window]);
  return { available, result: value?.key === key ? value.result : undefined, refresh };
}

export type ReceivedFingerprintProgress = FingerprintProgress & { receivedAt: number };

export function useModelFingerprint(
  client: UsageClient,
  target: FingerprintTarget | undefined,
  model: string | undefined,
) {
  const available = useSyncExternalStore(client.subscribe, client.connected);
  const workspaceId = target?.workspaceId;
  const agentId = target?.agentId;
  const key = JSON.stringify([workspaceId, agentId, model]);
  const [passive, setPassive] = useState<{ key: string; update: FingerprintUpdate }>();
  const [probe, setProbe] = useState<{
    key: string;
    outcome: ProbeOutcome | "running";
    progress?: ReceivedFingerprintProgress;
  }>();
  const [syncState, setSyncState] = useState<{
    key: string;
    outcome: FingerprintSyncOutcome | "syncing";
    progress?: ReceivedFingerprintProgress;
  }>();
  const active = useRef<AbortController | null>(null);
  const activeSync = useRef<AbortController | null>(null);
  const cancel = useCallback(() => active.current?.abort(), []);
  const cancelSync = useCallback(() => activeSync.current?.abort(), []);
  useEffect(() => {
    if (!available || !workspaceId || !agentId || !model) return;
    const controller = new AbortController();
    const receive = (update: FingerprintUpdate | null) => {
      if (
        !update ||
        update.model !== model ||
        update.workspaceId !== workspaceId ||
        update.agentId !== agentId
      )
        return;
      setPassive((previous) =>
        previous?.key === key && previous.update.timestamp > update.timestamp
          ? previous
          : { key, update },
      );
    };
    const unsubscribe = client.subscribePassive(receive);
    void client.fingerprint({ workspaceId, agentId }, controller.signal).then((update) => {
      if (!controller.signal.aborted) receive(update);
    });
    return () => {
      unsubscribe();
      controller.abort();
      const running = active.current;
      active.current = null;
      running?.abort();
      const syncing = activeSync.current;
      activeSync.current = null;
      syncing?.abort();
      setProbe((previous) =>
        previous?.key === key && previous.outcome === "running" ? undefined : previous,
      );
      setSyncState((previous) =>
        previous?.key === key && previous.outcome === "syncing" ? undefined : previous,
      );
    };
  }, [client, available, workspaceId, agentId, model, key]);
  const detect = useCallback(() => {
    if (!available || !workspaceId || !agentId || !model || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProbe({ key, outcome: "running" });
    void client
      .probe({ workspaceId, agentId, expectedModel: model }, controller.signal, (progress) => {
        if (active.current === controller)
          setProbe({
            key,
            outcome: "running",
            progress: { ...progress, receivedAt: performance.now() },
          });
      })
      .then((outcome) => {
        if (active.current !== controller) return;
        active.current = null;
        setProbe({ key, outcome });
      });
  }, [client, available, workspaceId, agentId, model, key]);
  const syncBank = useCallback(() => {
    if (!available || !workspaceId || !agentId || !model || activeSync.current) return;
    const controller = new AbortController();
    activeSync.current = controller;
    setSyncState({ key, outcome: "syncing" });
    void client
      .syncFingerprint({ workspaceId, agentId }, controller.signal, undefined, (progress) => {
        if (activeSync.current === controller)
          setSyncState({
            key,
            outcome: "syncing",
            progress: { ...progress, receivedAt: performance.now() },
          });
      })
      .then((outcome) => {
        if (activeSync.current !== controller) return;
        activeSync.current = null;
        setSyncState({ key, outcome });
      });
  }, [client, available, workspaceId, agentId, model, key]);
  return {
    available,
    passive: passive?.key === key ? passive.update : undefined,
    probe: probe?.key === key ? probe.outcome : undefined,
    syncState: syncState?.key === key ? syncState.outcome : undefined,
    probeProgress:
      probe?.key === key && probe.progress?.kind === "probe" ? probe.progress : undefined,
    syncProgress:
      syncState?.key === key && syncState.progress?.kind === "sync"
        ? syncState.progress
        : undefined,
    detect,
    syncBank,
    cancel,
    cancelSync,
  };
}
