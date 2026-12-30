import { lstatSync } from "node:fs";
import { join } from "node:path";
import { storageAdapter } from "yoke-wire/local-storage";

export const { storageLayout, statePath, resolveInbox } = storageAdapter(lstatSync, join);
