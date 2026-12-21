import { AgySession as NativeSession } from "avionics/compat";
import { formatPanelToolUse } from "./tool-display";
export {
  AGY_INSTRUCTIONS,
  AGY_MEDIA_WARN_BYTES,
  AGY_TIMINGS,
  type BackgroundRun,
} from "avionics/compat";

export class AgySession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
