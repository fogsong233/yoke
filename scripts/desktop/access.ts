import { readFileSync } from "node:fs";
import { z } from "zod";
import { writePrivateFile } from "../../server/local/platform/private-files";
import { desktopAccess } from "./profile";

export interface DesktopRuntime {
  readonly desktopEnabled: boolean;
  setDesktop(enabled: boolean): Promise<void>;
  onDesktopChanged?: (enabled: boolean) => void;
}

export const desktopCommand = z.strictObject({
  type: z.literal("desktop_access"),
  request: z.int().positive(),
  enabled: z.boolean(),
});
export type DesktopReceipt = {
  request: number;
  enabled: boolean;
  outcome: "applied" | "save_failed" | "runtime_rejected" | "unconfirmed";
};

function save(file: string, current: string, next: string) {
  writePrivateFile(file, next, () => {
    if (readFileSync(file, "utf8") !== current) throw Error("Configuration changed");
  });
  return { current, next };
}

export async function changeDesktop(
  file: string,
  runtime: DesktopRuntime,
  enabled: boolean,
): Promise<DesktopReceipt["outcome"]> {
  // Stop accepting input and disconnect peers before touching the filesystem.
  // Wait for the native helper to exit even if persistence fails.
  const stopped = enabled ? undefined : runtime.setDesktop(false);
  let saved;
  try {
    const raw = readFileSync(file, "utf8");
    saved = save(file, raw, desktopAccess(raw, enabled));
  } catch {
    await stopped;
    return "save_failed";
  }
  if (enabled) {
    try {
      await runtime.setDesktop(true);
      if (!runtime.desktopEnabled) throw Error("Desktop not enabled");
    } catch {
      const revoke = runtime.setDesktop(false);
      try {
        save(file, saved.next, saved.current);
      } finally {
        await revoke;
      }
      return "runtime_rejected";
    }
  }
  await stopped;
  if (runtime.desktopEnabled !== enabled) throw Error("Desktop state unconfirmed");
  return "applied";
}
