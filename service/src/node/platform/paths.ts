import * as path from "path";
// MSYS2 Git prints /d/repo. Older Windows builds saved it as \d\repo.
export function fromMsysPath(input: string): string {
  if (process.platform !== "win32") return input;
  const drive = /^[/\\]([a-z])(?:[/\\]|$)/i.exec(input);
  return drive
    ? path.win32.normalize(drive[1].toUpperCase() + ":\\" + input.slice(drive[0].length))
    : input;
}
