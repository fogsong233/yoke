import type { WorkspaceControllers } from "../core/controllers/useWorkspaceControllers";
import type { Drafts } from "../core/controllers/useDrafts";
import type { Navigation } from "../core/navigation";
import type { useServer } from "../state/useServer";

export type StudioProps = {
  nav: Navigation;
  drafts: Drafts;
  controllers: WorkspaceControllers;
  server: ReturnType<typeof useServer>;
  openSettings: () => void;
};
