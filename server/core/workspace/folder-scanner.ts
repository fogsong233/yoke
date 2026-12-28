import type { GitInfo, PrInfo } from "agent-team-wire/protocol/git";

// What the scanner keeps up to date: anything that works in a folder.
export interface GitTarget {
  cwd: string;
  git: GitInfo | null;
  pr: PrInfo | null;
}

interface FolderState {
  git: GitInfo | null;
  pr: PrInfo | null;
  prBranch: string | null;
  prFetchedAt: number;
}

// Branch and PR info per folder. One scan per folder, not per workspace (a
// folder often hosts many workspaces). `git status` is cheap and runs every
// tick; `gh pr view` is a network call, refreshed on branch change, after a
// turn ends, or once a minute. A pass still in flight skips the next tick
// instead of piling up.
export class FolderScanner<T extends GitTarget> {
  private scanning = false;
  private cache = new Map<string, FolderState>();
  private refreshing = new Map<string, Promise<FolderState>>();
  private generation = 0;

  constructor(
    private targets: () => T[],
    private onChange: (target: T) => void,
    private status: (cwd: string) => Promise<GitInfo | null>,
    private pullRequest: (cwd: string, branch: string | null) => Promise<PrInfo | null>,
  ) {}

  // The folder's last known state, to seed a new target from the first frame.
  cached(cwd: string): { git: GitInfo | null; pr: PrInfo | null } | undefined {
    return this.cache.get(cwd);
  }

  requestPrRefresh(cwd: string): void {
    const entry = this.cache.get(cwd);
    if (entry) entry.prFetchedAt = 0;
  }

  clear(): void {
    this.generation++;
    this.cache.clear();
    this.refreshing.clear();
    this.scanning = false;
  }

  async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    const generation = this.generation;
    try {
      const folders = new Map<string, T[]>();
      for (const target of this.targets()) {
        const group = folders.get(target.cwd);
        if (group) group.push(target);
        else folders.set(target.cwd, [target]);
      }
      for (const cwd of this.cache.keys()) {
        if (!folders.has(cwd) && !this.refreshing.has(cwd)) this.cache.delete(cwd);
      }
      await Promise.all(
        Array.from(folders, async ([cwd, targets]) => {
          const { git, pr } = await this.refresh(cwd);
          if (generation !== this.generation) return;
          for (const target of targets) {
            if (target.git === git && target.pr === pr) continue;
            target.git = git;
            target.pr = pr;
            this.onChange(target);
          }
        }),
      );
    } finally {
      if (generation === this.generation) this.scanning = false;
    }
  }

  async refresh(cwd: string): Promise<{ git: GitInfo | null; pr: PrInfo | null }> {
    const pending = this.refreshing.get(cwd);
    if (pending) return pending;
    const work = this.scanFolder(cwd);
    this.refreshing.set(cwd, work);
    try {
      return await work;
    } finally {
      if (this.refreshing.get(cwd) === work) this.refreshing.delete(cwd);
    }
  }

  async scanTarget(target: T): Promise<void> {
    const generation = this.generation;
    const cwd = target.cwd;
    if (!cwd) return;
    const { git, pr } = await this.refresh(cwd);
    if (generation !== this.generation || target.cwd !== cwd) return;
    if (target.git === git && target.pr === pr) return;
    target.git = git;
    target.pr = pr;
    this.onChange(target);
  }

  private async scanFolder(cwd: string): Promise<FolderState> {
    const first = !this.cache.has(cwd);
    const entry = this.cache.get(cwd) ?? { git: null, pr: null, prBranch: null, prFetchedAt: 0 };
    this.cache.set(cwd, entry);

    // Keep the cached objects when nothing changed so targets can be
    // compared by identity below.
    const git = await this.status(cwd);
    if (first || !sameGit(entry.git, git)) entry.git = git;
    const branch = entry.git?.branch ?? null;

    const branchChanged = branch !== entry.prBranch;
    if (branchChanged || Date.now() - entry.prFetchedAt >= 60_000) {
      entry.prFetchedAt = Date.now();
      entry.prBranch = branch;
      const pr = await this.pullRequest(cwd, branch);
      // A failed lookup keeps the previous PR unless the branch moved, so a
      // flaky gh call does not make the link flicker.
      const next = pr ?? (branchChanged ? null : entry.pr);
      if (!samePr(entry.pr, next)) entry.pr = next;
    }

    return entry;
  }
}

function sameGit(a: GitInfo | null, b: GitInfo | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.branch === b.branch && a.dirty === b.dirty && a.ahead === b.ahead && a.behind === b.behind
  );
}

function samePr(a: PrInfo | null, b: PrInfo | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.url === b.url &&
    a.title === b.title &&
    a.state === b.state &&
    a.base === b.base &&
    a.draft === b.draft &&
    a.checks === b.checks
  );
}
