import { useState } from "react";
import { readDefaultSide, setDefaultSide } from "../shell/layoutState";
import { setColorMode, useColorMode } from "../ui/colorMode";
import { setHideAgentCommands, useHideAgentCommands } from "../ui/commandPreference";

export function Appearance(_props: { quick?: boolean } = {}) {
  const mode = useColorMode();
  const hidden = useHideAgentCommands();
  const [side, setSide] = useState(readDefaultSide);
  return (
    <div className="appearance-settings">
      <div className="appearance-row">
        <span>Appearance</span>
        <div className="appearance-segment" role="group" aria-label="Appearance">
          <button type="button" aria-pressed={mode === "dark"} onClick={() => setColorMode("dark")}>
            Dark
          </button>
          <button
            type="button"
            aria-pressed={mode === "light"}
            onClick={() => setColorMode("light")}
          >
            Light
          </button>
        </div>
      </div>
      <div className="appearance-row">
        <label htmlFor="default-stage-side">Default stage side</label>
        <select
          id="default-stage-side"
          value={side}
          onChange={(event) => {
            const value = event.target.value === "left" ? "left" : "right";
            setSide(value);
            setDefaultSide(value);
          }}
        >
          <option value="left">Left</option>
          <option value="right">Right</option>
        </select>
      </div>
      <label className="appearance-row">
        Hide built-in agent commands
        <input
          type="checkbox"
          role="switch"
          checked={hidden}
          onChange={(event) => setHideAgentCommands(event.target.checked)}
        />
      </label>
      <dl className="appearance-shortcuts">
        <dt>Quick open</dt>
        <dd>
          <kbd>Ctrl+K</kbd>
        </dd>
        <dt>Swap panes</dt>
        <dd>
          <kbd>Alt+S</kbd>
        </dd>
        <dt>Toggle Explorer</dt>
        <dd>
          <kbd>Ctrl+B</kbd>
        </dd>
        <dt>Search message history</dt>
        <dd>
          <kbd>Ctrl+Shift+F</kbd>
        </dd>
      </dl>
    </div>
  );
}
