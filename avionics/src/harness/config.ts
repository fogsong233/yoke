import type { DriverId } from "../types";

export const builtinHarnesses = ["claude", "codex", "cursor", "agy", "qoder"] as const;

export type HarnessMode = "auto" | "system" | "managed" | "custom";
export type HarnessSource = "configured" | "system" | "managed" | "environment" | "package";
export type HarnessUnavailable =
  | "disabled"
  | "missing_executable"
  | "missing_sdk"
  | "missing_managed"
  | "unsupported_managed"
  | "invalid_installation"
  | "probe_failed";

export interface HarnessModel {
  readonly id: string;
  readonly label?: string;
}

export interface HarnessConfig {
  readonly driver?: "acp";
  readonly label?: string;
  readonly enabled?: boolean;
  readonly mode?: HarnessMode;
  readonly executable?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly proxy?: string | false;
  readonly auto_update?: boolean;
  readonly models?: readonly HarnessModel[];
}

export type HarnessConfigs = Readonly<Partial<Record<DriverId, HarnessConfig>>>;

export interface HarnessStatus {
  readonly id: DriverId;
  readonly mode: HarnessMode;
  readonly label?: string;
  readonly available: boolean;
  readonly source?: HarnessSource;
  readonly executable?: string;
  readonly version?: string;
  readonly code?: HarnessUnavailable;
  readonly canInstall: boolean;
  readonly installState: "idle" | "installing" | "failed";
}
