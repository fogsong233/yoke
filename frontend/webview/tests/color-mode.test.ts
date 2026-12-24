import { expect, it } from "vitest";
import { setColorMode, startColorMode } from "../src/ui/colorMode";

it.each([
  [{ theme: "bloom" }, "light"],
  [{ theme: "bloom", night: true }, "dark"],
  [{ theme: "workbench" }, "dark"],
  [{ theme: "one-dark" }, "dark"],
  [{ theme: "ember" }, "dark"],
  [{ theme: "lagoon" }, "dark"],
] as const)("migrates %j to %s and keeps the manual mode", (preference, mode) => {
  const key = "agent-team.appearance";
  localStorage.setItem(key, JSON.stringify(preference));
  const stop = startColorMode();
  try {
    expect(document.documentElement.dataset.theme).toBe(mode);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ theme: mode });
    setColorMode(mode === "light" ? "dark" : "light");
    expect(document.documentElement.dataset.theme).not.toBe(mode);
    expect(localStorage.getItem(key)).toBe(
      JSON.stringify({ theme: document.documentElement.dataset.theme }),
    );
  } finally {
    stop();
  }
});
