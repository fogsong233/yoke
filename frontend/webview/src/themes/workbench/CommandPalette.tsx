import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTransient } from "../../core/navigation";
import { useOverlayDismiss } from "../../workspace/dialogs";
import { WbIcon } from "./icons";

export interface Command {
  id: string;
  title: string;
  icon: string;
  detail?: string;
  keywords?: string;
  disabled?: boolean;
  destination?: boolean;
  run: () => void;
}

function matchScore(text: string, query: string) {
  const exact = text.indexOf(query);
  if (exact >= 0) return exact === 0 ? 0 : exact + 1;
  let index = -1;
  for (const letter of query) {
    index = text.indexOf(letter, index + 1);
    if (index < 0) return Infinity;
  }
  return 100 + index;
}

function filterCommands(commands: readonly Command[], query: string) {
  const normalized = query.trim().toLowerCase();
  const words = normalized.split(/\s+/).filter(Boolean);
  const enabled = commands.filter((command) => !command.disabled);
  if (!words.length) return enabled;
  return enabled
    .map((command) => {
      const title = command.title.toLowerCase();
      const detail = `${command.detail ?? ""} ${command.keywords ?? ""}`.toLowerCase();
      const score = words.reduce(
        (total, word) => total + Math.min(matchScore(title, word), 200 + matchScore(detail, word)),
        0,
      );
      return { command, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => a.score - b.score)
    .map(({ command }) => command);
}

export function CommandPalette({
  commands,
  initialQuery = "",
  menu = false,
  onClose,
}: {
  commands: readonly Command[];
  initialQuery?: string;
  menu?: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const listId = useId();
  const focus = useRef<HTMLElement>(null);
  const option = useRef<HTMLElement>(null);
  const overlay = useOverlayDismiss(onClose);
  useTransient(onClose);
  const entries = menu
    ? commands.filter((command) => !command.destination)
    : filterCommands(commands, query);
  const enabled = entries.filter((command) => !command.disabled);
  const active = enabled[Math.min(index, enabled.length - 1)];
  const activeIndex = active ? entries.indexOf(active) : -1;
  const optionId = (index: number) => `${listId}-${index}`;
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const el = focus.current;
    el?.focus();
    return () => {
      if (previous instanceof HTMLElement && document.activeElement === el) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    option.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, active?.id]);

  function run(command: Command) {
    if (command.disabled) return;
    onClose();
    command.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose();
      return;
    }
    if (!enabled.length) return;
    const current = enabled.indexOf(active);
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        setIndex((current + delta + enabled.length) % enabled.length);
        break;
      }
      case "Home":
      case "End":
        if (!menu) return;
        e.preventDefault();
        setIndex(e.key === "Home" ? 0 : enabled.length - 1);
        break;
      case "Enter":
        e.preventDefault();
        run(active);
        break;
    }
  }

  const list = (
    <div
      id={listId}
      className="wb-command-list"
      role={menu ? "menu" : "listbox"}
      aria-label={menu ? "Main menu" : "Commands"}
      aria-activedescendant={menu && activeIndex >= 0 ? optionId(activeIndex) : undefined}
      tabIndex={menu ? -1 : undefined}
      ref={
        menu
          ? (el) => {
              focus.current = el;
            }
          : undefined
      }
    >
      {entries.map((command, i) => (
        <button
          key={command.id}
          id={optionId(i)}
          ref={
            i === activeIndex
              ? (el) => {
                  option.current = el;
                }
              : undefined
          }
          type="button"
          role={menu ? "menuitem" : "option"}
          aria-selected={menu ? undefined : i === activeIndex}
          className="wb-command-item"
          data-selected={i === activeIndex}
          tabIndex={-1}
          disabled={command.disabled}
          onPointerMove={() => {
            if (!command.disabled) setIndex(enabled.indexOf(command));
          }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => run(command)}
        >
          <WbIcon name={command.icon} size={14} />
          <span className="wb-clip">{command.title}</span>
          {command.detail && <span className="wb-command-detail wb-clip">{command.detail}</span>}
        </button>
      ))}
      {!entries.length && (
        <p className="wb-side-message" role="status">
          No matching commands.
        </p>
      )}
    </div>
  );
  return (
    <div
      className={menu ? "wb-menu-backdrop" : "wb-command-backdrop"}
      {...overlay}
      onKeyDown={onKeyDown}
    >
      {menu ? (
        <div className="wb-menu">{list}</div>
      ) : (
        <div
          className="wb-command-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Command Palette"
        >
          <div className="wb-command-input">
            <WbIcon name="search" />
            <input
              ref={(el) => {
                focus.current = el;
              }}
              type="text"
              role="combobox"
              aria-label="Search commands and workspaces"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={activeIndex < 0 ? undefined : optionId(activeIndex)}
              placeholder="Go to workspace or run command…"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
            />
          </div>
          {list}
        </div>
      )}
    </div>
  );
}
