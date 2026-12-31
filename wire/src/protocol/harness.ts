import { z } from "zod";

export const builtinHarnessIds = ["claude", "codex", "cursor", "agy", "qoder"] as const;
export const maxNodeModels = 500;
const isBuiltin = (id: string) => builtinHarnessIds.some((name) => name === id);
export const harnessId = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/)
  .refine((id) => !Object.hasOwn(Object.prototype, id));
export const harnessModes = ["auto", "system", "managed", "custom"] as const;
const mode = z.enum(harnessModes);
const label = z.string().trim().min(1).max(200);
const value = z
  .string()
  .max(8192)
  .refine((text) => !text.includes("\0"));
const executable = value.refine((path) => /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(path));
const key = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
  .refine((name) => !Object.hasOwn(Object.prototype, name));
const environment = z.record(key, value).refine((entries) => Object.keys(entries).length <= 64);
const model = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(128)
    .refine((id) => !/[\u0000-\u001f]/.test(id)),
  label: label.optional(),
});
const proxy = z.union([
  z.literal(false),
  z.url({ protocol: /^https?$/ }).refine((input) => {
    const url = URL.parse(input);
    return !!url && url.port !== "0" && url.pathname === "/" && !url.search && !url.hash;
  }),
]);

export const harnessConfig = z.strictObject({
  driver: z.literal("acp").optional(),
  label: label.optional(),
  enabled: z.boolean().optional(),
  mode: mode.optional(),
  executable: executable.optional(),
  args: z.array(value).max(64).optional(),
  env: environment.optional(),
  models: z
    .array(model)
    .max(64)
    .refine((items) => new Set(items.map((m) => m.id)).size === items.length)
    .optional(),
  proxy: proxy.optional(),
  auto_update: z.boolean().optional(),
});
export type HarnessConfig = z.infer<typeof harnessConfig>;
export const harnessConfigs = z.record(harnessId, harnessConfig).superRefine((entries, ctx) => {
  for (const [id, config] of Object.entries(entries)) {
    const issue = (field: keyof HarnessConfig, message: string) =>
      ctx.addIssue({ code: "custom", path: [id, field], message });
    if (isBuiltin(id)) {
      if (config.driver || config.models)
        issue("driver", "Use a separate id for a custom ACP driver");
      if (id === "cursor" && (config.executable || config.args?.length || config.mode === "custom"))
        issue("executable", "Configure an external Cursor CLI as a custom ACP harness");
    } else {
      if (config.driver !== "acp") issue("driver", "Custom harnesses require the ACP driver");
      if (config.mode !== undefined && config.mode !== "custom")
        issue("mode", "Use custom mode with ACP");
    }
    if ((config.mode === "custom" || config.driver === "acp") && !config.executable)
      issue("executable", "An absolute executable path is required");
    if (config.mode === "managed" && config.executable)
      issue("executable", "Managed harnesses use the installed executable");
  }
  if (Object.keys(entries).length > 64)
    ctx.addIssue({ code: "custom", message: "At most 64 harnesses can be configured" });
  const customModels = Object.values(entries).reduce(
    (count, cfg) => count + (cfg.driver === "acp" ? Math.max(1, cfg.models?.length ?? 0) : 0),
    0,
  );
  if (customModels > 256)
    ctx.addIssue({ code: "custom", message: "At most 256 custom models can be configured" });
});

export const harnessStatus = z.object({
  id: harnessId,
  mode,
  label: label.optional(),
  available: z.boolean(),
  source: z.enum(["configured", "system", "managed", "environment", "package"]).optional(),
  executable: value.optional(),
  version: z.string().optional(),
  code: z
    .enum([
      "disabled",
      "missing_executable",
      "missing_sdk",
      "missing_managed",
      "unsupported_managed",
      "invalid_installation",
      "probe_failed",
    ])
    .optional(),
  canInstall: z.boolean(),
  installState: z.enum(["idle", "installing", "failed"]),
});
export type HarnessStatus = z.infer<typeof harnessStatus>;

const visibleConfig = harnessConfig.omit({ env: true, proxy: true }).extend({
  proxy: z.union([proxy, z.literal(true)]).optional(),
});
export const harnessSettings = z.object({
  editable: z.boolean(),
  entries: z.array(
    z.object({ status: harnessStatus, config: visibleConfig, envKeys: z.array(key) }),
  ),
});
export type HarnessSettings = z.infer<typeof harnessSettings>;

const target = { version: z.string().min(1).max(128), id: harnessId };
const request = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("save"),
    ...target,
    config: harnessConfig.omit({ env: true }),
    clearProxy: z.boolean().optional(),
    env: z.record(key, value.nullable()).optional(),
  }),
  z.strictObject({ action: z.literal("remove"), ...target }),
  z.strictObject({ action: z.literal("install"), ...target }),
]);
export const harnessRequest = z.strictObject({ harness: request });
export type HarnessRequest = z.infer<typeof harnessRequest>;
export const harnessSettingsFailure = z.strictObject({
  harnessError: z.enum(["forbidden", "conflict", "invalid", "failed"]),
});
export const harnessErrorStatus = {
  forbidden: 403,
  conflict: 409,
  invalid: 400,
  failed: 500,
} as const satisfies Record<z.infer<typeof harnessSettingsFailure>["harnessError"], number>;
export function isHarnessRequest(body: unknown): boolean {
  return !!body && typeof body === "object" && Object.hasOwn(body, "harness");
}
