import { STATE_CURRENT, STATE_INBOX, STATE_LEGACY } from "./kernel/storage-names";

export const currentState = STATE_CURRENT;
export const legacyState = STATE_LEGACY;
export type StateName = typeof currentState | typeof legacyState;

export function isStateName(name: string): name is StateName {
  return name === currentState || name === legacyState;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function inboxDirectory(id: string, name: StateName = currentState) {
  return [name, STATE_INBOX, id].join("/");
}

export function parseInbox(path: string) {
  const [name, inbox, id, ...extra] = path.split("/");
  return isStateName(name) && inbox === STATE_INBOX && id && uuid.test(id) && extra.length === 0
    ? { name, id }
    : undefined;
}
