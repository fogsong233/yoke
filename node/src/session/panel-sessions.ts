import type { NativeHostOptions } from "avionics";
import { AgySession } from "./agy";
import { ClaudeSession } from "./claude";
import { CodexSession } from "./codex";
import { CursorSession } from "./cursor";
import { QoderSession } from "./qoder";

export const panelSessions = {
  claude: ClaudeSession,
  codex: CodexSession,
  cursor: CursorSession,
  agy: AgySession,
  qoder: QoderSession,
} satisfies Required<NonNullable<NativeHostOptions["sessions"]>>;
