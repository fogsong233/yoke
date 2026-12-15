export const RAW_LIMIT = 10 * 1024 * 1024;
export const RAW_TOO_LARGE = "Files of 10 MB or more require a peer download.";

export interface FileQuery {
  cwd: string;
  project: boolean;
  op: string;
  query: Record<string, string>;
  base?: string | null;
  line?: number;
}
