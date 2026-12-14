import { useSyncExternalStore, type ReactNode } from "react";
import {
  fonts,
  bloomFont,
  getAppearance,
  sizes,
  subscribeAppearance,
  availableThemes,
  updateAppearance,
} from "../appearance";
import { Icon } from "../panels/Icon";
import { BloomOptions } from "../bloom/Controls";

export function Appearance({ quick = false }: { quick?: boolean }) {
  const { theme, prefs, saved, device } = useSyncExternalStore(subscribeAppearance, getAppearance);

  function field(id: "font" | "size", label: string, options: ReactNode) {
    const reset = `Reset ${label.toLowerCase()} to theme default`;
    return (
      <div className="dialog-field appearance-field">
        <span>
          <label htmlFor={id}>{label}</label>
          <button
            className="appearance-reset"
            title={reset}
            aria-label={reset}
            disabled={prefs[id] === undefined}
            onClick={() => {
              document.getElementById(id)?.focus();
              updateAppearance({ [id]: undefined });
            }}
          >
            <Icon name="clear" />
          </button>
        </span>
        <select
          id={id}
          value={prefs[id] ?? ""}
          onChange={(e) => {
            const value = e.target.value;
            if (id === "font")
              updateAppearance({ font: (value || undefined) as keyof typeof fonts | undefined });
            else updateAppearance({ size: value ? Number(value) : undefined });
          }}
        >
          {options}
        </select>
      </div>
    );
  }

  return (
    <>
      <p className="dialog-body">Changes apply immediately in this browser.</p>
      {!saved && (
        <div role="alert">Browser storage unavailable. Changes will last until reload.</div>
      )}
      {!quick && (
        <label className="dialog-field">
          <span>Theme</span>
          <select value={theme.id} onChange={(e) => updateAppearance({ theme: e.target.value })}>
            {availableThemes(device).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {theme.id === "bloom" && <BloomOptions />}
      {field(
        "font",
        "Font",
        <>
          <option value="">
            {theme.defaults.font === "bloom"
              ? bloomFont.name + " (default)"
              : `Theme default (${fonts[theme.defaults.font].name})`}
          </option>
          {Object.entries(fonts).map(([id, font]) => (
            <option key={id} value={id}>
              {font.name}
            </option>
          ))}
        </>,
      )}
      {field(
        "size",
        "Font size",
        <>
          <option value="">Theme default ({theme.defaults.size} px)</option>
          {sizes.map((size) => (
            <option key={size} value={size}>
              {size} px
            </option>
          ))}
        </>,
      )}
    </>
  );
}
