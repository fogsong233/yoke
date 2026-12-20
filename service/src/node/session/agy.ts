import { AgySession as NativeSession } from "yoke/src/compat";
import { formatPanelToolUse } from "./tool-display";
export {
  AGY_INSTRUCTIONS,
  AGY_MEDIA_WARN_BYTES,
  AGY_TIMINGS,
  type BackgroundRun,
} from "yoke/src/compat";

export class AgySession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
