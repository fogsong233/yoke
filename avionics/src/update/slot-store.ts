import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, isAbsolute, normalize, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DriverId } from "../types";

export interface HarnessSlot {
  readonly version: string;
  readonly directory: string;
  readonly entrypoint: string;
  readonly sha256: string;
}

export interface SlotState {
  readonly current?: HarnessSlot;
  readonly previous?: HarnessSlot;
  readonly failures?: number;
  readonly rejectedVersion?: string;
}

export function checkEntrypoint(value: string): void {
  const file = normalize(value);
  if (
    !value ||
    /[:\u0000]/.test(value) ||
    isAbsolute(file) ||
    /(^|[/\\])\.\.([/\\]|$)/.test(value) ||
    file === "." ||
    file === ".." ||
    file.startsWith(".." + sep)
  ) {
    throw new Error("The harness entrypoint must be inside its installation directory");
  }
}

function isSlot(value: unknown): value is HarnessSlot {
  if (!value || typeof value !== "object") return false;
  const slot = value as Partial<HarnessSlot>;
  if (
    typeof slot.version !== "string" ||
    !slot.version ||
    typeof slot.directory !== "string" ||
    !/^slot-[a-f0-9-]{36}$/.test(slot.directory) ||
    typeof slot.entrypoint !== "string" ||
    typeof slot.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(slot.sha256)
  )
    return false;
  checkEntrypoint(slot.entrypoint);
  return true;
}

export class SlotStore {
  constructor(readonly root: string) {}

  directory(driver: DriverId): string {
    return join(this.root, "harness-" + Buffer.from(driver).toString("hex"));
  }

  executable(driver: DriverId, slot: HarnessSlot): string {
    if (!isSlot(slot)) throw new Error("Invalid harness slot");
    return join(this.directory(driver), slot.directory, slot.entrypoint);
  }

  async locked<T>(driver: DriverId, operation: () => Promise<T>): Promise<T> {
    const dir = this.directory(driver);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dir, "install.lock.sqlite"), { timeout: 0 });
    try {
      db.exec("BEGIN EXCLUSIVE");
      return await operation();
    } finally {
      db.close();
    }
  }

  load(driver: DriverId): SlotState {
    let file: string;
    try {
      file = readFileSync(join(this.directory(driver), "slots.json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    const value: unknown = JSON.parse(file);
    if (!value || typeof value !== "object") throw new Error("Invalid harness slot metadata");
    const { current, previous, failures, rejectedVersion } = value as SlotState;
    if (
      (current !== undefined && !isSlot(current)) ||
      (previous !== undefined && !isSlot(previous)) ||
      (failures !== undefined && (!Number.isSafeInteger(failures) || failures < 0)) ||
      (rejectedVersion !== undefined && typeof rejectedVersion !== "string")
    ) {
      throw new Error("Invalid harness slot metadata");
    }
    return { current, previous, failures, rejectedVersion };
  }

  save(driver: DriverId, state: SlotState): void {
    const dir = this.directory(driver);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, `slots-${randomUUID()}.tmp`);
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(state) + "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, join(dir, "slots.json"));
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
