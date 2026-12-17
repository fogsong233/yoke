import { z } from "zod";
import { fileRevision, shareRef } from "./shares";

const id = z.string().min(1).max(180);
const folder = shareRef.omit({ revision: true });
const target = folder.extend({ device: id });
export const searchGrant = z
  .object({
    type: z.literal("grant_task_search"),
    requestId: z.int().positive().optional(),
    workspaceId: id,
    agentId: id,
    targets: z
      .array(target)
      .min(1)
      .max(4)
      .refine((t) => new Set(t.map((f) => f.device)).size === t.length),
  })
  .strict();

export const searchFilter = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .regex(/^[^/\\\p{Cc}]+$/u),
    since: z.int().nonnegative().optional(),
    before: z.int().nonnegative().optional(),
    minBytes: z.int().nonnegative().optional(),
    maxBytes: z.int().nonnegative().optional(),
  })
  .strict();

export const binding = z
  .object({
    grant: z.uuid(),
    workspaceId: id,
    agentId: id,
    expires: z.int().positive(),
  })
  .strict();

export const delegatedSearch = binding.extend({ ref: folder, filter: searchFilter });
export const searchResult = z
  .object({
    files: z
      .array(
        z
          .object({
            path: z.string().min(1).max(4096),
            size: z.int().nonnegative(),
            modified: z.int(),
            revision: fileRevision,
          })
          .strict(),
      )
      .max(100),
    partial: z.boolean(),
  })
  .strict();
export type SearchGrant = z.infer<typeof searchGrant>;
export type SearchFilter = z.infer<typeof searchFilter>;
export type SearchBinding = z.infer<typeof binding>;
export type DelegatedSearch = z.infer<typeof delegatedSearch>;
export type SearchResult = z.infer<typeof searchResult>;
export type SearchRun = { device: string } & (
  | { status: "running" | "offline" | "cancelled" | "failed" }
  | { status: "done"; result: SearchResult }
);
