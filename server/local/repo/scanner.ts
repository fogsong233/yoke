import { gitStatus, getPrInfo } from "./git";
import { FolderScanner, type GitTarget } from "../../core/workspace/folder-scanner";
export type { GitTarget } from "../../core/workspace/folder-scanner";

export class GitScanner<T extends GitTarget> extends FolderScanner<T> {
  constructor(
    targets: () => T[],
    onChange: (target: T) => void,
    status = gitStatus,
    pullRequest = getPrInfo,
  ) {
    super(targets, onChange, status, pullRequest);
  }
}
