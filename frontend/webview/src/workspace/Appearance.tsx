import { setColorMode, useColorMode } from "../ui/colorMode";
import { setHideAgentCommands, useHideAgentCommands } from "../ui/commandPreference";

export function Appearance() {
  const mode = useColorMode();
  const hidden = useHideAgentCommands();
  return (
    <div className="appearance-settings">
      <div className="appearance-row">
        <span>Appearance</span>
        <div className="appearance-segment" role="group" aria-label="Theme">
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
        <dt>Toggle sidebar</dt>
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
