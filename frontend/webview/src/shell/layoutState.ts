import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "../core/settings";

export type StageSide = "left" | "right";
export const narrowScreen = "(width < 900px)";
const sideKey = "agent-team.stage.side";
const defaultSideKey = "agent-team.stage.defaultSide";
const sidebarKey = "agent-team.explorer.width";
const ratioKey = "agent-team.stage.chatRatio";

function subscribeToNarrowScreen(listener: () => void) {
  const query = window.matchMedia?.(narrowScreen);
  query?.addEventListener?.("change", listener);
  return () => query?.removeEventListener?.("change", listener);
}

export function useNarrowScreen() {
  return useSyncExternalStore(
    subscribeToNarrowScreen,
    () => window.matchMedia?.(narrowScreen).matches ?? false,
  );
}

export function readDefaultSide(): StageSide {
  return readSetting(defaultSideKey) === "left" ? "left" : "right";
}

export function setDefaultSide(side: StageSide) {
  writeSetting(defaultSideKey, side);
}

function readSides(): Map<string, StageSide> {
  try {
    const raw: unknown = JSON.parse(readSetting(sideKey) ?? "[]");
    if (Array.isArray(raw))
      return new Map(
        raw.filter(
          (item): item is [string, StageSide] =>
            Array.isArray(item) &&
            typeof item[0] === "string" &&
            (item[1] === "left" || item[1] === "right"),
        ),
      );
  } catch {
    // Storage can contain damaged data.
  }
  return new Map();
}

export function useStageSide(conversationId?: string) {
  const [sides, setSides] = useState(readSides);
  const side = (conversationId && sides.get(conversationId)) || readDefaultSide();

  useLayoutEffect(() => {
    if (!conversationId) return;
    setSides((current) =>
      current.has(conversationId) ? current : new Map(current).set(conversationId, side),
    );
  }, [conversationId, side]);
  useEffect(() => writeSetting(sideKey, JSON.stringify([...sides])), [sides]);

  return {
    side,
    swap: () => {
      if (conversationId)
        setSides((current) =>
          new Map(current).set(conversationId, side === "left" ? "right" : "left"),
        );
    },
  };
}

export const sidebarLimits = { min: 200, max: 400, fallback: 288 };
export const ratioLimits = { min: 28, max: 72, fallback: 50 };

type Limits = typeof sidebarLimits;

export function limitSize(value: number, { min, max }: Limits) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function useSize(key: string, limits: Limits) {
  const [value, setValue] = useState(() => {
    const saved = Number(readSetting(key));
    return Number.isFinite(saved) && saved > 0 ? limitSize(saved, limits) : limits.fallback;
  });
  const [preview, setPreview] = useState<number>();
  return {
    value: preview ?? value,
    change: (next: number | undefined, commit = false) => {
      if (commit && next !== undefined) {
        const size = limitSize(next, limits);
        setValue(size);
        writeSetting(key, String(size));
      }
      setPreview(next === undefined || commit ? undefined : limitSize(next, limits));
    },
  };
}

export function usePaneSizes() {
  const sidebar = useSize(sidebarKey, sidebarLimits);
  const ratio = useSize(ratioKey, ratioLimits);
  return { sidebar, ratio };
}
