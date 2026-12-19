import { useLayoutEffect, useRef } from "react";
import type { HostInfo } from "../../state/useServer";
import { agentState } from "../../workspace/agents";
import { WbIcon } from "./icons";
import type { EditorTabsModel } from "./useEditorTabs";

export function EditorTabs({
  tabs,
  connected,
  hosts,
}: {
  tabs: EditorTabsModel;
  connected: boolean;
  hosts: HostInfo[];
}) {
  const { activeKey, entries, revealRequests, select, close } = tabs;
  const strip = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    const tab = selected.current;
    const list = strip.current;
    if (!tab || !list) return;
    const reveal = () => tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(reveal);
    resize.observe(list);
    return () => resize.disconnect();
  }, [activeKey, revealRequests]);
  useLayoutEffect(() => {
    if (restoreFocus.current) selected.current?.focus({ preventScroll: true });
    restoreFocus.current = false;
  }, [entries.length]);

  function closeTab(key: string, tab: Element | null) {
    restoreFocus.current = tab?.contains(document.activeElement) ?? false;
    close(key);
  }

  return (
    <div
      ref={strip}
      className="wb-editor-tabs"
      role="tablist"
      aria-label="Workspace tabs"
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"),
        );
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        let next = 0;
        if (event.key === "End") next = buttons.length - 1;
        if (event.key === "ArrowLeft") next = (index + buttons.length - 1) % buttons.length;
        if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
        event.preventDefault();
        buttons[next].focus();
        buttons[next].click();
      }}
    >
      {entries.map(({ key, name, mode, workspace, project }, index) => {
        const active = key === activeKey;
        const switchable = !!workspace && !!project;
        const unread = workspace?.unread ?? 0;
        const host = workspace && hosts.find((entry) => entry.id === workspace.hostId);
        const offline =
          !connected ||
          (!!workspace &&
            !(host?.connected ?? (workspace.hostId === "local" && hosts.length === 0)));
        const states = workspace?.agents.map(agentState) ?? [];
        const tone = offline
          ? "offline"
          : workspace?.archivedAt != null
            ? "idle"
            : states.includes("working")
              ? "working"
              : states.includes("waiting")
                ? "waiting"
                : "idle";
        const description = [
          mode === "board" ? "Board" : "Conversation",
          tone,
          unread > 0 && `${unread} unread`,
        ].filter(Boolean);
        return (
          <div
            key={key}
            className="wb-editor-tab"
            data-active={active}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              closeTab(key, event.currentTarget);
            }}
          >
            <button
              ref={active ? selected : undefined}
              type="button"
              role="tab"
              aria-selected={active}
              aria-description={description.join(", ")}
              tabIndex={active || (!activeKey && index === 0) ? 0 : -1}
              className="wb-editor-select"
              data-unread={unread > 0}
              title={[name, description.join(" · ")].join("\n")}
              onClick={() => select(key)}
            >
              <span className="wb-dot" data-tone={tone} aria-hidden="true" />
              {mode === "board" && (
                <span className="wb-editor-mode">
                  <WbIcon name="board" size={13} />
                </span>
              )}
              <span className="wb-stream-clip wb-editor-name">{name}</span>
            </button>
            <div className="wb-tab-tools">
              {switchable && (
                <>
                  <button
                    type="button"
                    aria-label={`Show conversation for ${name}`}
                    aria-pressed={mode === "chat"}
                    title="Conversation"
                    onClick={() => select(key, "chat")}
                  >
                    <WbIcon name="chat" size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Show Board for ${name}`}
                    aria-pressed={mode === "board"}
                    title="Board"
                    onClick={() => select(key, "board")}
                  >
                    <WbIcon name="board" size={13} />
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label={`Close ${name} tab`}
                title="Close tab"
                onClick={(event) => closeTab(key, event.currentTarget.closest(".wb-editor-tab"))}
              >
                <WbIcon name="close" size={13} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
