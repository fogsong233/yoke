export interface Project {
  taskProject?: true;
  hostId?: string;
  id: string;
  name: string;
  root: string;
  leadWorkspaceId: string | null;
  createdAt: number;
  // Filed away with its sessions: the sidebar keeps it apart, the lead is
  // still there to ask.
  archivedAt?: number | null;
}
