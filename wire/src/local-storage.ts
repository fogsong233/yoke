import { stateLayout } from "./state-directory";
import { currentState, inboxDirectory, legacyState, parseInbox } from "./state-names";

export class StateDirectoryError extends Error {
  constructor(
    readonly code: "state_conflict" | "invalid_state",
    message: string,
  ) {
    super(message);
  }
}

export function storageAdapter(
  lstat: (
    file: string,
    options: { throwIfNoEntry: false },
  ) => { isDirectory(): boolean } | undefined,
  join: (...parts: string[]) => string,
) {
  function storageLayout(base: string) {
    const current = lstat(join(base, currentState), { throwIfNoEntry: false });
    const legacy = lstat(join(base, legacyState), { throwIfNoEntry: false });
    const layout = stateLayout(!!current, !!legacy);
    if (layout.kind === "conflict")
      throw new StateDirectoryError(
        "state_conflict",
        `Both ${currentState} and ${legacyState} exist in ${base}. Select one state directory before continuing.`,
      );
    if ((current && !current.isDirectory()) || (legacy && !legacy.isDirectory()))
      throw new StateDirectoryError(
        "invalid_state",
        `Yoke state must be an ordinary directory in ${base}`,
      );
    return { ...layout, root: join(base, layout.name) };
  }
  return {
    storageLayout,
    statePath: (base: string, ...parts: string[]) => join(storageLayout(base).root, ...parts),
    resolveInbox: (base: string, dir: string, create: boolean) => {
      const inbox = parseInbox(dir);
      if (!inbox || (!create && lstat(join(base, inbox.name), { throwIfNoEntry: false })))
        return dir;
      return inboxDirectory(inbox.id, storageLayout(base).name);
    },
  };
}
