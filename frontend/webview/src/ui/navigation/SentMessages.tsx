import { t as uiText, useLocale } from "../../i18n";
import { NavigationContext, useTransient } from "../../core/navigation";
import { Surface } from "../Surface";
import { memo, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Message, Workspace } from "../../state/useServer";
import { Icon } from "../../ui/icons";

const clock = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function matches(m: Message, query: string) {
  if (m.kind !== "user" || m.from) return false;
  if (!query) return true;
  const hit = (text: string) => text.toLowerCase().includes(query);
  return (
    hit(m.content) ||
    (m.forwardRef && hit(m.forwardRef.preview)) ||
    m.images?.some((image) => hit(image.name))
  );
}

function excerpt(text: string, query: string) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return text;
  const start = Math.max(0, at - 36);
  return (
    <>
      {start > 0 && "…"}
      {text.slice(start, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

const SentCard = memo(function SentCard({
  message,
  query,
  onJump,
}: {
  message: Message;
  query: string;
  onJump: (id: string, card: HTMLElement) => void;
}) {
  useLocale();
  return (
    <Surface
      as="button"
      className="sent-card"
      data-sent-id={message.id}
      onClick={(e) => onJump(message.id, e.currentTarget)}
    >
      {message.forwardRef && (
        <span className="sent-quote">{excerpt(message.forwardRef.preview, query)}</span>
      )}
      {message.content && <span className="sent-body">{excerpt(message.content, query)}</span>}
      {message.images?.map((image, i) => (
        <span key={i} className="sent-image">
          <img alt="" loading="lazy" src={image.url} width={32} height={32} />
          <span>{excerpt(image.name, query)}</span>
        </span>
      ))}
      <span className="sent-date">
        {message.status === "queued" && uiText("queued2")}
        <span aria-hidden="true" className="sent-you">
          {uiText("you")}
        </span>
        <time>{clock.format(message.timestamp)}</time>
      </span>
    </Surface>
  );
});

export function SentMessages({
  workspace,
  messages = workspace.messages,
  memberName,
  connected,
  onEarlier,
  onClose,
  onJump,
  stopActions,
}: {
  workspace: Workspace;
  messages?: Message[];
  memberName?: string;
  connected: boolean;
  onEarlier: () => void;
  onClose: () => void;
  onJump: (id: string, card: HTMLElement) => void;
  stopActions?: ReactNode;
}) {
  useLocale();
  const nav = useContext(NavigationContext);
  const [key] = useState(() => nav?.getSnapshot().key);
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState(() => (key ? (nav?.filters.get(key) ?? "") : ""));
  const query = filter.trim().toLowerCase();
  const matchesQuery = messages.filter((m) => matches(m, query));
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const beforeSearch = useRef(0);
  const first = workspace.messages[0];
  const cursor = first?.timestamp;
  const previousTop = useRef(0);
  const touchY = useRef<number | undefined>(undefined);
  const requested = useRef<number | undefined>(undefined);
  const pending = useRef<{
    first: string;
    query: string;
    anchor?: HTMLElement;
    top: number;
    count: number;
  } | null>(null);
  const { hasMore, loadingOlder } = workspace;
  const count = matchesQuery.length;
  const earlier = () => {
    const box = list.current;
    if (
      !box ||
      !connected ||
      !hasMore ||
      loadingOlder ||
      !cursor ||
      pending.current ||
      (requested.current !== undefined && cursor >= requested.current) ||
      box.closest("[data-leaving]")
    )
      return;
    requested.current = cursor;
    const anchor = box.querySelector<HTMLElement>(".sent-card") ?? undefined;
    pending.current = { first: first.id, query, anchor, top: anchor?.offsetTop ?? 0, count };
    onEarlier();
  };
  const change = (value: string) => {
    if (list.current && value.trim().toLowerCase() !== query) {
      if (!query) beforeSearch.current = list.current.scrollTop;
    }
    if (key) nav?.filters.set(key, value);
    setFilter(value);
  };
  const dismissSearch = () => {
    change("");
    setSearching(false);
    back.current?.focus({ preventScroll: true });
  };
  useTransient(() => setSearching(false), searching);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (searching) input.current?.focus({ preventScroll: true });
  }, [searching]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = query ? 0 : beforeSearch.current;
    previousTop.current = list.current?.scrollTop ?? 0;
  }, [query]);
  const fill = useRef(true);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    if (!connected) {
      pending.current = null;
      requested.current = undefined;
      return;
    }
    if (loadingOlder) return;
    const saved = pending.current;
    if (saved) {
      if (first?.id === saved.first) return;
      pending.current = null;
      if (saved.query !== query) return;
      if (count > saved.count) {
        if (saved.anchor?.isConnected) {
          box.scrollTop += saved.anchor.offsetTop - saved.top;
        }
        previousTop.current = box.scrollTop;
      }
      fill.current = count > saved.count && box.scrollHeight <= box.clientHeight + 1;
    }
    if (fill.current && !query && hasMore && cursor && box.clientHeight && box.scrollTop < 120) {
      fill.current = false;
      earlier();
    }
  });
  return (
    <section
      className="sent-view"
      aria-label={uiText("myMessages")}
      onPointerDownCapture={(e) => {
        if (searching && e.target instanceof Element && !e.target.closest(".sent-field"))
          input.current?.blur();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (searching) dismissSearch();
          else onClose();
        }
      }}
    >
      <header className="sent-heading">
        <button
          ref={back}
          className="sent-back"
          aria-label={uiText("backToConversation")}
          onClick={onClose}
        >
          <Icon name="chevronDown" />
        </button>
        <div>
          <h2>{uiText("myMessages")}</h2>
          <span className="clip">
            {memberName && "@" + memberName + " · "}
            {workspace.name}
          </span>
        </div>
        <span className="sent-count" aria-live="polite">
          {matchesQuery.length}
        </span>
      </header>
      <div
        className="sent-list"
        ref={list}
        data-filtered={!!query}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          if (top < 120 && top < previousTop.current) earlier();
          previousTop.current = top;
        }}
        onTouchStart={(e) => {
          touchY.current = e.touches.length === 1 ? e.touches[0].clientY : undefined;
        }}
        onTouchMove={(e) => {
          if (
            e.touches.length === 1 &&
            touchY.current !== undefined &&
            e.touches[0].clientY - touchY.current > 15 &&
            e.currentTarget.scrollTop < 120
          ) {
            touchY.current = undefined;
            earlier();
          }
        }}
        onWheel={(e) => {
          if (e.deltaY < 0 && e.currentTarget.scrollTop < 120) earlier();
        }}
        onKeyDown={(e) => {
          if ((e.key === "ArrowUp" || e.key === "PageUp") && e.currentTarget.scrollTop < 120)
            earlier();
        }}
        tabIndex={0}
      >
        {hasMore && (
          <span className="sent-earlier" role="status">
            {!connected
              ? uiText("reconnectToLoadEarlierMessages")
              : loadingOlder
                ? uiText("loading")
                : uiText("pullDownForEarlierMessages")}
          </span>
        )}
        {matchesQuery.map((message) => (
          <SentCard key={message.id} message={message} query={query} onJump={onJump} />
        ))}
        {!matchesQuery.length && (
          <p className="sent-empty">
            {query ? uiText("noMatchingMessages") : uiText("noMessagesFromYou")}
            {workspace.hasMore && uiText("inLoadedHistory")}
          </p>
        )}
      </div>
      <div className="sent-search" data-open={searching}>
        {stopActions && <div className="ui-interrupts">{stopActions}</div>}
        <button
          type="button"
          className="sent-find icon-button"
          data-filtered={!!query}
          title={query ? uiText("filteredBy") + filter.trim() + "”" : undefined}
          aria-label={uiText("searchMyMessages")}
          aria-expanded={searching}
          disabled={searching}
          aria-hidden={searching}
          onClick={() => setSearching(true)}
        >
          <Icon name="search" />
        </button>
        <Surface
          className="sent-field"
          inert={!searching}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setSearching(false);
          }}
        >
          <Icon name="search" />
          <input
            ref={input}
            type="text"
            inputMode="search"
            role="searchbox"
            aria-label={uiText("filterMyMessages")}
            placeholder={
              workspace.hasMore ? uiText("searchLoadedMessages") : uiText("searchMyMessages")
            }
            value={filter}
            onChange={(e) => change(e.target.value)}
          />
          <button
            aria-label={uiText("closeSearch")}
            onPointerDown={(e) => e.preventDefault()}
            onClick={dismissSearch}
          >
            <Icon name="close" />
          </button>
        </Surface>
      </div>
    </section>
  );
}
