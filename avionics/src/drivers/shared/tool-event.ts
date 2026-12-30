import type { EventEmitter } from "node:events";
import type { AvionicsEvent } from "../../types";
import type { StreamEvent } from "./session-state";

export type ToolDetails = Pick<
  Extract<AvionicsEvent, { kind: "tool_result" }>,
  "rawInput" | "rawOutput" | "status" | "sourceName" | "durationMs"
>;

// The host forwards every argument of "event" over the wire. Keep SDK
// payloads on a private channel observed only by the standalone adapter.
export const nativeToolEvent = Symbol("nativeToolEvent");

export function emitTool(backend: EventEmitter, event: StreamEvent, details: ToolDetails) {
  if (!backend.emit(nativeToolEvent, event, details)) backend.emit("event", event);
}
