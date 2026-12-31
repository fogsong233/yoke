const approvalStatuses = ["waiting", "notifications_blocked"] as const;
type ApprovalStatus = (typeof approvalStatuses)[number];

export type SurfaceApproval =
  | { kind: "projection"; status: ApprovalStatus }
  | { kind: "control"; status: ApprovalStatus; leaseId: string };

export function readSurfaceApproval(value: unknown): SurfaceApproval | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { kind, status, leaseId } = value as Record<string, unknown>;
  const approval = approvalStatuses.find((option) => option === status);
  if (!approval) return;
  if (kind === "projection") return { kind, status: approval };
  if (
    kind === "control" &&
    typeof leaseId === "string" &&
    leaseId.length > 0 &&
    leaseId.length <= 256
  )
    return { kind, status: approval, leaseId };
}
