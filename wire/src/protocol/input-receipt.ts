import type { SurfaceInputReceipt } from "./surface";

export const inputStatuses = ["applied", "stale", "failed", "reset"] as const;
export const maxInputSequence = 0x7fffffff;

export function isSurfaceId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && /^[^\s]+$/u.test(value);
}

export function isInputSequence(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maxInputSequence
  );
}

// The browser's binary channel only needs this small acknowledgement record.
export function readInputReceipt(
  message: Record<string, unknown>,
): SurfaceInputReceipt | undefined {
  const { type, hostId, surfaceId, leaseId, inputSeq } = message;
  const status = inputStatuses.find((value) => value === message.status);
  if (
    type === "surface_input_receipt" &&
    isSurfaceId(hostId) &&
    isSurfaceId(surfaceId) &&
    isSurfaceId(leaseId) &&
    isInputSequence(inputSeq) &&
    status
  )
    return { type, hostId, surfaceId, leaseId, inputSeq, status };
}
