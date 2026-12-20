import { QoderSession as NativeSession } from "yoke/src/compat";
import { formatPanelToolUse } from "./tool-display";
export { readQoderUsage } from "yoke/src/compat";

export class QoderSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
