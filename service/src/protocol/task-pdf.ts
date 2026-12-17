import type { SearchGrant, SearchRun } from "./task-search";
export type SearchReceipt = Pick<
  SearchGrant,
  "workspaceId" | "agentId" | "requestId" | "targets"
> & { runs: SearchRun[] };
import { z } from "zod";
import { fileRevision, shareId, shareRef } from "./shares";
export const PDF_BYTES = 64 * 1024 * 1024;
export const IMAGE_BYTES = 768 * 1024;
export const selectedPdf = z.strictObject({
  path: z
    .string()
    .max(4096)
    .regex(/\.pdf$/i),
  size: z.int().min(1).max(PDF_BYTES),
  ref: shareRef.extend({ revision: fileRevision }),
});
export const preparePdf = z.strictObject({
  id: z.uuid(),
  expires: z.int().positive(),
  source: selectedPdf.optional(),
});
export const extractImages = z.strictObject({
  type: z.literal("extract_images"),
  requestId: z.int().positive(),
  workspaceId: z.string().min(1),
  agentId: z.string().min(1),
  device: shareId,
  revision: fileRevision,
  destination: shareId,
  allowRead: z.literal(true),
  allowExtract: z.literal(true),
});
export const pdfResult = z
  .strictObject({
    images: z
      .array(
        z
          .string()
          .max((4 * IMAGE_BYTES) / 3)
          .regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/),
      )
      .max(12),
    partial: z.boolean(),
  })
  .refine((v) => v.images.reduce((s, i) => s + i.length, 0) <= (4 * IMAGE_BYTES) / 3);
export type PdfResult = z.infer<typeof pdfResult>;
export type SelectedPdf = z.infer<typeof selectedPdf>;
