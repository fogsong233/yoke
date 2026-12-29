import { humanInput, type SurfaceHumanInput } from "agent-team-wire/protocol/surface";

// The URL navigation action is specific to browser tabs.
export const desktopAction = humanInput.refine(
  (input) => input.type !== "navigate",
  "URL navigation is only available on browser surfaces",
);
export type DesktopAction = SurfaceHumanInput;
