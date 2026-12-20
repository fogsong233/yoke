import { CursorSession as NativeSession } from "yoke/src/compat";
import { formatPanelToolUse } from "./tool-display";
export { AGENT_DEFAULTS, HIDDEN_CALL_SHOWN_MS, type CursorSdk } from "yoke/src/compat";

export class CursorSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
