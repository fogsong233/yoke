export interface GitInfo {
  branch: string | null;
  // Modified + untracked entries in the working tree.
  dirty: number;
  ahead: number;
  behind: number;
}

export type PrState = "open" | "merged" | "closed";
export type CheckState = "success" | "failure" | "pending";

export interface PrInfo {
  number: number;
  url: string;
  title: string;
  state: PrState;
  draft: boolean;
  // Rolled-up CI status; null when the PR has no checks.
  checks: CheckState | null;
  // The branch it merges into.
  base?: string | null;
}
