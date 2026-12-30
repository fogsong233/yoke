import { t as uiText, useLocale } from "../i18n";
import { DRIVE, folderPath } from "../core/file-path";
import type { Workspace } from "../state/useServer";
import { isAgentActive } from "./agents";

export type FolderSession = Pick<
  Workspace,
  "id" | "name" | "cwd" | "hostId" | "agents" | "archivedAt" | "task"
>;

function key(cwd: string) {
  const path = folderPath(cwd);
  if (!DRIVE.test(path) && !path.startsWith("/")) return;
  const normalized = path.replace(/\/+$/, "") || "/";
  return DRIVE.test(path) || path.startsWith("//") ? normalized.toLowerCase() : normalized;
}

export function FolderActivity({
  workspaces,
  hostId,
  cwd,
  currentId,
}: {
  workspaces: readonly FolderSession[];
  hostId: string;
  cwd: string;
  currentId?: string;
}) {
  useLocale();
  const folder = key(cwd);
  if (!folder) return null;
  const names: string[] = [];
  for (const w of workspaces) {
    if (
      w.hostId !== hostId ||
      w.task ||
      w.archivedAt != null ||
      !w.agents.some(isAgentActive) ||
      key(w.cwd) !== folder
    )
      continue;
    if (w.id !== currentId) names.push(w.name);
    else {
      const running = w.agents.filter(isAgentActive);
      if (running.length > 1) names.push(...running.map((a) => a.name));
    }
  }
  if (!names.length) return null;
  const label = names.join(", ");
  return (
    <div
      className="folder-activity"
      role="status"
      title={uiText("concurrentEditsMayConflictActiveInThis") + label}
    >
      {uiText("activeInThisFolder") + " "}
      <bdi>{label}</bdi>
    </div>
  );
}
