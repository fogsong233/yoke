import { CursorSession as NativeSession } from "avionics/compat";
import { formatPanelToolUse } from "./tool-display";
export { AGENT_DEFAULTS, HIDDEN_CALL_SHOWN_MS, type CursorSdk } from "avionics/compat";

export class CursorSession extends NativeSession {
  protected override formatToolUse = formatPanelToolUse;
}
