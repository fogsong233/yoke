import { QoderSession as NativeSession } from "yoke/compat";
import { formatPanelToolUse } from "./tool-display";
export { readQoderUsage } from "yoke/compat";

export class QoderSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
