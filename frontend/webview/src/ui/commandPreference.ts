import { useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "../core/settings";

const key = "hide_agent_commands";
const listeners = new Set<() => void>();
let hidden = readSetting(key) === "1";

function update(next: boolean) {
  hidden = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) update(readSetting(key) === "1");
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setHideAgentCommands(value: boolean) {
  writeSetting(key, value ? "1" : null);
  update(value);
}

export function useHideAgentCommands() {
  return useSyncExternalStore(subscribe, () => hidden);
}
