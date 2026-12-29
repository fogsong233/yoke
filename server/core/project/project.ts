export interface ProjectFolder {
  hostId: string;
  path: string;
}

export interface Project {
  taskProject?: true;
  hostId?: string;
  id: string;
  name: string;
  root: string;
  // The primary root stays with the lead and its plugin. Extra folders are
  // explicit destinations for new sessions, never grants to existing ones.
  folders?: ProjectFolder[];
  leadWorkspaceId: string | null;
  createdAt: number;
  // Filed away with its sessions: the sidebar keeps it apart, the lead is
  // still there to ask.
  archivedAt?: number | null;
}
