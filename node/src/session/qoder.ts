import { QoderSession as NativeSession } from "avionics/compat";
import { formatPanelToolUse } from "./tool-display";
export { readQoderUsage } from "avionics/compat";

export class QoderSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
