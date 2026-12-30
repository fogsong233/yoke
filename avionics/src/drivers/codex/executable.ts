import {
  environmentExecutable,
  executableFile,
  packagedExecutable,
  systemExecutable,
} from "../../harness/executables";

export function codexBinary(): string {
  const override = environmentExecutable("codex");
  if (override) {
    if (!executableFile(override))
      throw new Error("YOKE_CODEX_BIN must be an absolute path to the Codex executable");
    return override;
  }
  const executable = systemExecutable("codex") ?? packagedExecutable("codex");
  if (!executable) throw new Error("Codex CLI not found");
  return executable;
}
