import type { ThemeProps } from "../../appearance";
import { useEffect } from "react";
import { BRAND_NAME } from "../../core/brand";
import { WbIcon } from "./icons";

export function Titlebar({
  controllers: { session, inspector },
  primaryOpen,
  secondaryOpen,
  menuOpen,
  onMenu,
  onPalette,
  onTogglePrimary,
  onToggleSecondary,
  onSearch,
  shortcutsDisabled,
  openSettings,
}: ThemeProps & {
  primaryOpen: boolean;
  secondaryOpen: boolean;
  menuOpen: boolean;
  onMenu: () => void;
  onPalette: () => void;
  onTogglePrimary: () => void;
  onToggleSecondary: () => void;
  onSearch: () => void;
  shortcutsDisabled: boolean;
}) {
  useEffect(() => {
    if (shortcutsDisabled) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        (!event.ctrlKey && !event.metaKey)
      )
        return;
      const key = event.key.toLowerCase();
      const action = event.shiftKey
        ? key === "f"
          ? onSearch
          : undefined
        : key === "k"
          ? onPalette
          : key === "b"
            ? onTogglePrimary
            : undefined;
      if (!action) return;
      event.preventDefault();
      if (!event.repeat) action();
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [shortcutsDisabled, onTogglePrimary, onPalette, onSearch]);
  const { activeWs, activeProject } = session;
  const board = inspector.boardProject;
  const label = board
    ? `${board.name} — Board`
    : activeProject && activeWs
      ? `${activeProject.name} — ${activeWs.name}`
      : (activeWs?.name ?? BRAND_NAME);
  const modifier = /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";
  return (
    <header className="wb-titlebar">
      <div className="wb-title-left">
        <button
          type="button"
          className="wb-brand"
          aria-label={`${BRAND_NAME} menu`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={onMenu}
        >
          <WbIcon name="brand" />
          <span className="wb-clip">{BRAND_NAME}</span>
        </button>
      </div>
      <button
        type="button"
        className="wb-command-center"
        aria-label="Command Palette"
        aria-keyshortcuts="Control+K Meta+K"
        aria-haspopup="dialog"
        title={`Command Palette (${modifier}K)`}
        onClick={onPalette}
      >
        <WbIcon name="search" size={13} />
        <span className="wb-clip">{label}</span>
        <kbd aria-hidden="true">{modifier}K</kbd>
      </button>
      <div className="wb-title-right">
        <button
          type="button"
          className="wb-title-button"
          aria-label="Toggle Primary Side Bar"
          aria-keyshortcuts="Control+B Meta+B"
          aria-pressed={primaryOpen}
          title={`Toggle Primary Side Bar (${modifier}B)`}
          onClick={onTogglePrimary}
        >
          <WbIcon name="sidebar" />
        </button>
        <button
          type="button"
          className="wb-title-button"
          aria-label="Toggle Secondary Side Bar"
          aria-pressed={secondaryOpen}
          title="Toggle Secondary Side Bar"
          onClick={onToggleSecondary}
        >
          <WbIcon name="inspector" />
        </button>
        <button
          type="button"
          className="wb-title-button"
          aria-label="Settings"
          title="Settings"
          onClick={openSettings}
        >
          <WbIcon name="settings" />
        </button>
      </div>
    </header>
  );
}
