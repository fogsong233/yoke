export const DRIVE = /^[a-z]:[\\/]/i;

export function folderPath(path: string): string {
  if (DRIVE.test(path)) return path[0].toUpperCase() + path.slice(1).replaceAll("\\", "/");
  return path.startsWith("\\\\") ? path.replaceAll("\\", "/") : path;
}
