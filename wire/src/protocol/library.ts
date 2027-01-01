import { z } from "zod";
import { events, modelOption } from "./device";
import { AGENT_ACTIONS } from "../kernel/bindings";
import { principalId } from "../transport/peer-owner";
import { rtcCommand, transferRequest } from "./transfer";
import { delegateSurface, surfaceOperation } from "./surface";
import { permissionActions } from "./permissions";
import { fingerprintRunProgress, probeNodeRequest, usageDelivery } from "./usage";
import { route } from "../transport/signal";

export const libraryRecordId = z
  .string()
  .regex(/^[\w-]{1,180}$/)
  .refine((id) => !Object.hasOwn(Object.prototype, id));
const key = libraryRecordId;
const path = z.string().max(4096);
const cwd = z.object({ cwd: path });
const library = z.uuid();
export const libraryDeviceId = z
  .string()
  .min(1)
  .max(4096)
  .refine((id) => !id.includes("\0"));
export const libraryIce = z.object({ library, route });
export const libraryRecordOwner = z.strictObject({
  kind: z.literal("library"),
  libraryId: library,
});
export type LibraryRecordOwner = z.infer<typeof libraryRecordOwner>;

export const libraryDevice = z.object({
  id: libraryDeviceId,
  label: z.string(),
  taskChat: z.literal(true).optional(),
  codexOnly: z.literal(true).optional(),
  accounts: z.array(z.string()),
  defaultAccount: z.string().nullable(),
  projects: z.object({ model: z.string().optional(), effort: z.string().optional() }),
  models: z.array(modelOption).optional(),
});
export type LibraryDevice = z.infer<typeof libraryDevice>;
export const libraryDevices = z.object({ library, devices: z.array(libraryDevice) });

const session = z.object({ id: key });
const restore = session.extend({
  workspaceId: key,
  account: z.string().optional(),
  state: z.looseObject({
    sessionId: z.string().nullable(),
    config: z.looseObject({ cwd: path, task: z.literal(true).optional() }),
    usage: z.record(z.string(), z.number()),
  }),
});
const endpoint = cwd.extend({ id: key.optional(), principal: principalId.optional() });
const sessionActions = z.string().refine((action) => AGENT_ACTIONS.split("/").includes(action));

export const libraryExecution = z.object({
  library,
  hostId: libraryDeviceId,
  timeoutMs: z.int().positive().max(210_000).optional(),
  command: z.discriminatedUnion("method", [
    z.object({ method: z.literal("restore"), payload: restore }),
    z.object({ method: z.literal("restore_task"), payload: restore }),
    z.object({ method: z.literal("destroy"), payload: session }),
    z.object({ method: z.literal("fingerprint_rpc"), payload: probeNodeRequest }),
    z.object({
      method: z.literal("action"),
      payload: session.extend({ action: sessionActions, args: z.array(z.unknown()) }),
    }),
    z.object({
      method: z.literal("resolve"),
      payload: cwd.extend({ root: path.optional(), createIfMissing: z.boolean().optional() }),
    }),
    z.object({ method: z.enum(["trees", "git", "head"]), payload: cwd }),
    z.object({ method: z.literal("pr"), payload: cwd.extend({ branch: z.string().nullable() }) }),
    z.object({ method: z.literal("since"), payload: cwd.extend({ commit: z.string() }) }),
    z.object({
      method: z.literal("file"),
      payload: cwd.extend({ op: z.literal("/api/file"), query: z.object({ path: z.literal("") }) }),
    }),
    z.object({
      method: z.literal("transfer"),
      payload: endpoint.extend({ request: transferRequest }),
    }),
    z.object({ method: z.literal("rtc"), payload: endpoint.extend({ command: rtcCommand }) }),
  ]),
});

const relayed = { library, hostId: libraryDeviceId };
export const librarySessionFrame = z.discriminatedUnion("method", [
  z.object({
    ...relayed,
    method: z.literal("fingerprint_progress"),
    payload: fingerprintRunProgress,
  }),
  z.object({
    ...relayed,
    method: z.literal("event"),
    payload: session.extend({
      name: z.enum(events).optional(),
      args: z.array(z.unknown()).optional(),
      turn: z.number().optional(),
      status: z.unknown().optional(),
      wake: z.unknown().optional(),
    }),
  }),
  z.object({
    ...relayed,
    method: z.enum(["tool", "surface_tool"]),
    payload: session.extend({
      name: z.string(),
      args: z.record(z.string(), z.unknown()),
      grantId: z.string().optional(),
    }),
  }),
  z.object({
    ...relayed,
    method: z.literal("node_sync_usage"),
    payload: usageDelivery.extend({ id: key }),
  }),
]);

export const librarySurfaceBinding = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bind"),
    library,
    runId: z.uuid(),
    request: delegateSurface,
    durationMs: z.int().positive(),
  }),
  z.object({ type: z.literal("release"), library, runId: z.uuid() }),
]);
export const librarySurfaceCall = z.discriminatedUnion("type", [
  z.object({ type: z.literal("invoke"), library, runId: z.uuid(), operation: surfaceOperation }),
  z.object({ type: z.literal("ended"), library, runId: z.uuid() }),
]);

const permission = z.object({ library, id: z.uuid() });
export const libraryPermission = z.discriminatedUnion("type", [
  permission.extend({
    type: z.literal("authorize"),
    workspaceId: key,
    agentId: key,
    hostId: libraryDeviceId.optional(),
    action: z.enum(permissionActions),
    target: z.string().max(8192),
  }),
  permission.extend({ type: z.literal("release") }),
]);
export const libraryPermissionEnded = permission;
