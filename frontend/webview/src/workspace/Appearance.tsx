import { languagePreferences, readLanguage } from "yoke-wire/ui-language";
import { t as uiText, setLanguage, useLanguagePreference } from "../i18n";
import { setColorMode, useColorMode } from "../ui/colorMode";
import { setHideAgentCommands, useHideAgentCommands } from "../ui/commandPreference";

export function Appearance() {
  const mode = useColorMode();
  const hidden = useHideAgentCommands();
  const preference = useLanguagePreference();
  return (
    <div className="appearance-settings">
      <div className="appearance-row">
        <span>{uiText("appearance")}</span>
        <div className="appearance-segment" role="group" aria-label={uiText("theme")}>
          <button type="button" aria-pressed={mode === "dark"} onClick={() => setColorMode("dark")}>
            {uiText("dark")}
          </button>
          <button
            type="button"
            aria-pressed={mode === "light"}
            onClick={() => setColorMode("light")}
          >
            {uiText("light")}
          </button>
        </div>
      </div>
      <label className="appearance-row">
        {uiText("language")}
        <select
          value={preference}
          onChange={(event) => setLanguage(readLanguage(event.target.value))}
        >
          {languagePreferences.map((value) => (
            <option key={value} value={value}>
              {value === "system"
                ? uiText("systemDefault")
                : uiText(value === "en" ? "english" : "simplifiedChinese")}
            </option>
          ))}
        </select>
      </label>
      <label className="appearance-row">
        {uiText("hideBuiltInAgentCommands")}
        <input
          type="checkbox"
          role="switch"
          checked={hidden}
          onChange={(event) => setHideAgentCommands(event.target.checked)}
        />
      </label>
      <dl className="appearance-shortcuts">
        <dt>{uiText("quickOpen")}</dt>
        <dd>
          <kbd>Ctrl+K</kbd>
        </dd>
        <dt>{uiText("toggleSidebar")}</dt>
        <dd>
          <kbd>Ctrl+B</kbd>
        </dd>
        <dt>{uiText("searchMessageHistory")}</dt>
        <dd>
          <kbd>Ctrl+Shift+F</kbd>
        </dd>
      </dl>
    </div>
  );
}
