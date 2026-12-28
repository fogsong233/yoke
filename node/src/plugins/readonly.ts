import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { workerResult, type ReadonlyProgram } from "agent-team-wire/protocol/plugin";
import { containsSecrets, readApprovedScript, type Package } from "./snapshot";

export function runReadonly(
  pkg: Package,
  spec: ReadonlyProgram,
  input: unknown,
  signal?: AbortSignal,
  envAllowlist?: readonly string[],
) {
  const built = join(__dirname, "plugin-readonly-worker.js");
  const entry = existsSync(built) ? built : join(__dirname, "readonly-worker.ts");
  const source = readApprovedScript(pkg, spec.script);
  const timeout = spec.timeout_ms ?? 6000;
  signal?.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: { source, input: JSON.stringify(input), timeout },
      execArgv: [],
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 32 },
    });
    worker.once("message", (output: unknown) => void finish(output));
    worker.once("error", () => void finish());
    worker.once("exit", () => void finish());
    const timer = setTimeout(() => void finish(), timeout + 2500);
    const abort = () => void finish();
    signal?.addEventListener("abort", abort, { once: true });
    let settled = false;
    async function finish(output?: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      await worker.terminate().catch(() => {});
      if (typeof output === "string" && !containsSecrets(output, undefined, envAllowlist))
        resolve(output);
      else reject(Error("Read-only worker failed or exceeded its limits"));
    }
  }).then((output) => {
    const result = workerResult.parse(JSON.parse(output));
    if (containsSecrets(JSON.stringify(result), undefined, envAllowlist))
      throw Error("Worker output contains a secret");
    return result;
  });
}
