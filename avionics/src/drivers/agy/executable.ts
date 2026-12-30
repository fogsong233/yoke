import { systemExecutable } from "../../harness/executables";

export function agyBinary(): string {
  const executable = systemExecutable("agy");
  if (!executable) throw new Error("agy (Antigravity CLI) not found");
  return executable;
}
