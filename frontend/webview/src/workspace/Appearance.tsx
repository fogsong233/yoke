import { languagePreferences, readLanguage } from "yoke-wire/ui-language";
import { t as uiText, setLanguage, useLanguagePreference } from "../i18n";
import { useState } from "react";
import { Icon } from "../ui/icons";
import {
  sizeLimits,
  defaults,
  derivePalette,
  legible,
  defaultSizes,
  type Palette,
} from "../ui/appearance";
import { setColorMode, useColorMode, useDisplay, setDisplay } from "../ui/colorMode";
import { setHideAgentCommands, useHideAgentCommands } from "../ui/commandPreference";

const sizeFields = [
  ["ui", "fontUi"],
  ["chat", "fontChat"],
  ["list", "fontList"],
  ["code", "fontCode"],
  ["hint", "fontHint"],
] as const;
const colorFields = [
  ["seed", "seedColor"],
  ["panel", "panelColor"],
  ["surface", "surfaceColor"],
  ["accent", "accentColor"],
] as const;

export function Appearance() {
  const mode = useColorMode();
  const hidden = useHideAgentCommands();
  const preference = useLanguagePreference();
  const state = useDisplay();
  const colors = state[mode] ?? defaults[mode];
  const [invalid, setInvalid] = useState(false);
  const change = (key: keyof Palette, value: string) => {
    const next = key === "seed" ? derivePalette(mode, value) : { ...colors, [key]: value };
    const reject = !legible(mode, next);
    setInvalid(reject);
    if (!reject) setDisplay({ ...state, [mode]: next });
  };
  return (
    <div className="appearance-settings">
      <div className="appearance-segment" role="group" aria-label={uiText("theme")}>
        {(["dark", "light"] as const).map((m) => (
          <button
            type="button"
            key={m}
            aria-pressed={mode === m}
            onClick={() => {
              setColorMode(m);
              setInvalid(false);
            }}
          >
            <span
              className="theme-preview"
              aria-hidden="true"
              style={{
                background: (state[m] ?? defaults[m]).surface,
                color: (state[m] ?? defaults[m]).accent,
              }}
            >
              <i style={{ background: (state[m] ?? defaults[m]).panel }} />
            </span>
            <span>
              {uiText(m)}
              {m === mode && <Icon name="check" size={14} />}
            </span>
          </button>
        ))}
      </div>
      <section>
        <div className="appearance-row">
          <strong>{uiText("fontSizes")}</strong>
          <button
            type="button"
            className="text-button"
            aria-label={uiText("fontReset")}
            onClick={() => setDisplay({ ...state, fonts: defaultSizes })}
          >
            {uiText("resetAppearance")}
          </button>
        </div>
        {sizeFields.map(([role, key]) => (
          <label className="font-row" key={role}>
            {uiText(key)}
            <input
              type="range"
              aria-label={uiText(key)}
              min={10}
              max={sizeLimits[role]}
              step={1}
              value={state.fonts[role]}
              onChange={(e) =>
                setDisplay({
                  ...state,
                  fonts: { ...state.fonts, [role]: e.currentTarget.valueAsNumber },
                })
              }
            />
            <span>{state.fonts[role]}</span>
          </label>
        ))}
      </section>
      <section>
        <div className="appearance-row">
          <strong>{uiText("colors")}</strong>
          <button
            type="button"
            className="text-button"
            aria-label={uiText("colorReset")}
            onClick={() => {
              setInvalid(false);
              setDisplay({ ...state, [mode]: undefined });
            }}
          >
            {uiText("resetAppearance")}
          </button>
        </div>
        <div className="color-slots">
          {colorFields.map(([slot, key]) => (
            <label key={slot}>
              {uiText(key)}
              <span>
                <input
                  type="color"
                  aria-label={uiText(key)}
                  value={colors[slot]}
                  onChange={(event) => change(slot, event.currentTarget.value)}
                />
                <code>{colors[slot]}</code>
              </span>
            </label>
          ))}
        </div>
        {invalid && <small role="alert">{uiText("colorContrast")}</small>}
      </section>
      <section>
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
      </section>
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
