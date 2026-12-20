import { CursorSession as NativeSession } from "yoke/compat";
import { formatPanelToolUse } from "./tool-display";
export { AGENT_DEFAULTS, HIDDEN_CALL_SHOWN_MS, type CursorSdk } from "yoke/compat";

export class CursorSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
