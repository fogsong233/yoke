import { z } from "zod";

export const shareId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const fileRevision = z.string().regex(/^[a-f0-9]{64}$/);
export const shareRef = z
  .object({ share: shareId, version: z.uuid(), revision: fileRevision.optional() })
  .strict();
export const sharedFolders = z
  .array(
    z
      .object({
        id: shareId,
        version: z.uuid(),
        label: z.string().trim().min(1).max(128),
      })
      .strict(),
  )
  .max(64)
  .refine((items) => new Set(items.map((s) => s.id)).size === items.length);
export type ShareInfo = z.infer<typeof sharedFolders>[number];
export type ShareRef = z.infer<typeof shareRef>;
export type ShareTarget = ShareRef & { device: string };
export type FileTarget = string | ShareTarget;

export function sameTarget(a: FileTarget, b: FileTarget) {
  return typeof a === "string" || typeof b === "string"
    ? a === b
    : a.device === b.device &&
        a.share === b.share &&
        a.version === b.version &&
        a.revision === b.revision;
}

export const sharedRead = z
  .object({
    ref: shareRef,
    path: z.string().min(1).max(4096),
    raw: z.boolean(),
  })
  .strict();
export type SharedRead = z.infer<typeof sharedRead>;
