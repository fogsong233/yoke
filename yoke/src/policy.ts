import type { ExecutionPolicy } from "./types";

export function unsupportedPolicy(policy: ExecutionPolicy | undefined): Error | undefined {
  if (policy && Object.values(policy).some((value) => value !== undefined && value !== false)) {
    return new Error("This driver cannot enforce the requested execution policy");
  }
}
