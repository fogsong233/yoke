import { Surface } from "../ui/Surface";
import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type RefObject,
} from "react";
import type { Message, Workspace } from "../state/useServer";
import type { SentPull } from "./gestures";
import { BloomIcon } from "./Art";
import "./sent.css";

export function BloomFab({
  icon,
  className,
  ...props
}: ComponentPropsWithoutRef<"button"> & { icon: "edit" | "search" }) {
  return (
    <Surface
      as="button"
      shape="round"
      type="button"
      className={`bloom-fab ${className ?? ""}`}
      {...props}
    >
      <BloomIcon name={icon} />
    </Surface>
  );
}

const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
export function sentDestination(chat: HTMLElement, id: string, card: HTMLElement) {
  const bubble = document.getElementById("msg-" + id)?.querySelector<HTMLElement>(".message-body");
  if (!bubble || !chat.contains(bubble)) return;
  const origin = card.getBoundingClientRect();
  const align = () => {
    const box = chat.getBoundingClientRect();
    const current = bubble.getBoundingClientRect();
    const y = Math.max(box.top, Math.min(origin.top, box.bottom - Math.min(44, current.height)));
    const next = chat.scrollTop + current.top - y;
    chat.scrollTop = Math.max(0, Math.min(next, chat.scrollHeight - chat.clientHeight));
  };
  align();
  return { align, card, bubble, origin };
}
export function dismissSent(
  view: HTMLElement | null | undefined,
  close: () => void,
  landing?: ReturnType<typeof sentDestination>,
) {
  if (!view || !view.animate || reduced()) {
    close();
    return;
  }
  if (view.dataset.leaving) return;
  const translate = getComputedStyle(view).translate;
  view.dataset.leaving = "true";
  view.inert = true;
  if (landing) {
    const { card, bubble, origin } = landing;
    const target = bubble.getBoundingClientRect();
    card.dataset.returning = "";
    view.dataset.leaving = "jump";
    const options = { duration: 310, easing: "cubic-bezier(.2,.72,.23,1)" };
    for (const effect of card.getAnimations?.() ?? []) effect.cancel();
    const rect = card.getBoundingClientRect();
    const from = `translate(${origin.left - rect.left}px,${origin.top - rect.top}px)`;
    const to = `translate(${target.left - rect.left}px,${target.top - rect.top}px)`;
    card.animate?.(
      [
        { transform: from, clipPath: "inset(0 round 24px)" },
        {
          transform: to,
          clipPath: `inset(0 ${Math.max(0, rect.width - target.width)}px ${Math.max(0, rect.height - target.height)}px 0 round 25px 25px 7px 25px)`,
        },
      ],
      { ...options, fill: "forwards" },
    );
    bubble.animate?.(
      [{ borderBottomRightRadius: "24px" }, { borderBottomRightRadius: "7px" }],
      options,
    );
    bubble.querySelector(".user-author")?.animate?.([{ opacity: 0 }, { opacity: 1 }], options);
  }
  const motion = view.animate(
    landing
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [
          { translate, opacity: 1 },
          { translate: "55% 0", opacity: 0 },
        ],
    { duration: landing ? 310 : 245, easing: "cubic-bezier(.22,.7,.26,1)", fill: "forwards" },
  );
  motion.onfinish = motion.oncancel = () => {
    if (view.isConnected) {
      landing?.align();
      close();
    }
  };
}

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
        {message.status === "queued" && "Queued · "}
        <span aria-hidden="true" className="sent-you">
          You
        </span>
        <time>{clock.format(message.timestamp)}</time>
      </span>
    </Surface>
  );
});

function visibleCards(list: HTMLElement) {
  const box = list.getBoundingClientRect();
  const positions = new Map<string, DOMRect>();
  for (const row of list.querySelectorAll<HTMLElement>(".sent-card")) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= box.bottom) break;
    if (rect.bottom > box.top) positions.set(row.dataset.sentId!, rect);
  }
  return positions;
}

function drawCards(
  list: HTMLElement,
  transcript: HTMLElement,
  previous?: Map<string, DOMRect>,
  scrollTop = 0,
  pull?: SentPull,
) {
  const box = list.getBoundingClientRect();
  const view = transcript.getBoundingClientRect();
  const cards = Array.from(list.querySelectorAll<HTMLElement>(".sent-card"));
  const origin = (card: HTMLElement) => {
    const message = document.getElementById(`msg-${card.dataset.sentId!}`);
    return (message?.querySelector(".message-body") ?? message)?.getBoundingClientRect();
  };
  if (previous) {
    for (const card of cards) for (const effect of card.getAnimations?.() ?? []) effect.cancel();
    list.scrollTop = scrollTop;
  } else {
    list.style.removeProperty("--sent-before");
    list.style.removeProperty("--sent-after");
    const y = pull?.y ?? (view.top + view.bottom) / 2;
    let best = Infinity;
    let anchor: { start: DOMRect; target: DOMRect } | undefined;
    for (const card of cards) {
      const start = origin(card);
      if (!start) continue;
      const distance = Math.max(0, start.top - y, y - start.bottom);
      if (distance > best) break;
      best = distance;
      anchor = { start, target: card.getBoundingClientRect() };
    }
    if (anchor) {
      const { start, target } = anchor;
      const pinned = start.bottom > view.top && start.top < view.bottom;
      const position = Math.max(box.top + 4, Math.min(start.top, box.bottom - target.height - 8));
      const offset = list.scrollTop + target.top - position;
      if (pull && pinned) {
        // Let even the first or last card land beside the finger without clipping it.
        if (offset < 0) list.style.setProperty("--sent-before", -offset + "px");
        if (offset > 0) {
          const extra = offset - (list.scrollHeight - list.clientHeight);
          if (extra > 0) list.style.setProperty("--sent-after", extra + "px");
        }
      }
      list.scrollTop = Math.max(0, offset);
    }
  }
  if (reduced()) return;
  let stagger = 0;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    const start = previous ? previous.get(card.dataset.sentId!) : origin(card);
    const pinned =
      start !== undefined &&
      (previous !== undefined || (start.bottom > view.top && start.top < view.bottom));
    if (!pinned && (rect.bottom < box.top || rect.top > box.bottom)) continue;
    const x = pinned ? start.left - rect.left : previous ? -18 : -box.width * 0.62;
    const y = pinned
      ? start.top - rect.top
      : previous
        ? 15
        : start && start.bottom <= view.top
          ? box.top - rect.bottom - 18
          : box.bottom - rect.top + 18;
    const sx = pinned && rect.width ? start.width / rect.width : 0.86;
    const sy = pinned && rect.height ? Math.min(1.6, start.height / rect.height) : 0.88;
    const opening = !previous && pinned && pull;
    if (opening && opening.phase < 1)
      card.querySelector(".sent-you")?.animate?.([{ opacity: 1 - opening.phase }, { opacity: 0 }], {
        duration: 190,
        easing: "ease-out",
      });
    card.animate?.(
      [
        {
          transform: `translate(${x}px,${y}px) scale(${sx},${sy})`,
          opacity: pinned ? 1 : 0,
          borderBottomRightRadius: opening ? 7 + 17 * opening.phase + "px" : "24px",
        },
        { transform: "translate(2px,-1px) scale(1.008,1.015)", opacity: 1, offset: 0.76 },
        { transform: "none", opacity: 1 },
      ],
      {
        duration: previous ? 280 : 480,
        delay: pinned ? 0 : Math.min(stagger++ * 22, 100),
        easing: "cubic-bezier(.18,.74,.25,1)",
        fill: "backwards",
      },
    );
  }
}

export function SentMessages({
  workspace,
  messages = workspace.messages,
  memberName,
  transcript,
  pull,
  connected,
  onEarlier,
  onClose,
  onJump,
  stopActions,
}: {
  workspace: Workspace;
  messages?: Message[];
  memberName?: string;
  transcript: RefObject<HTMLElement | null>;
  pull?: SentPull;
  connected: boolean;
  onEarlier: () => void;
  onClose: () => void;
  onJump: (id: string, card: HTMLElement) => void;
  stopActions?: ReactNode;
}) {
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matchesQuery = messages.filter((m) => matches(m, query));
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const beforeSearch = useRef(0);
  const positions = useRef<Map<string, DOMRect> | undefined>(undefined);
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
      positions.current = visibleCards(list.current);
    }
    setFilter(value);
  };
  const dismissSearch = () => {
    change("");
    setSearching(false);
    back.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (searching) input.current?.focus({ preventScroll: true });
  }, [searching]);
  useLayoutEffect(() => {
    if (list.current && transcript.current)
      drawCards(
        list.current,
        transcript.current,
        positions.current,
        query ? 0 : beforeSearch.current,
        pull,
      );
    previousTop.current = list.current?.scrollTop ?? 0;
    positions.current = undefined;
  }, [transcript, query, pull]);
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
          if (!query) {
            const gap = parseFloat(box.style.getPropertyValue("--sent-before")) || 0;
            const remaining = Math.max(0, gap - (saved.anchor.offsetTop - saved.top));
            box.style.setProperty("--sent-before", remaining + "px");
          }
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
      aria-label="My messages"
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
          aria-label="Back to conversation"
          onClick={onClose}
        >
          <BloomIcon name="expand_more" />
        </button>
        <div>
          <h2>My messages</h2>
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
              ? "Reconnect to load earlier messages"
              : loadingOlder
                ? "Loading…"
                : "Pull down for earlier messages"}
          </span>
        )}
        {matchesQuery.map((message) => (
          <SentCard key={message.id} message={message} query={query} onJump={onJump} />
        ))}
        {!matchesQuery.length && (
          <p className="sent-empty">
            {query ? "No matching messages" : "No messages from you"}
            {workspace.hasMore && " in loaded history"}
          </p>
        )}
      </div>
      <div className="sent-search" data-open={searching}>
        {stopActions && <div className="bloom-interrupts">{stopActions}</div>}
        <BloomFab
          icon="search"
          className="sent-find"
          data-filtered={!!query}
          title={query ? "Filtered by “" + filter.trim() + "”" : undefined}
          aria-label="Search my messages"
          aria-expanded={searching}
          disabled={searching}
          aria-hidden={searching}
          onClick={() => setSearching(true)}
        />
        <Surface
          className="sent-field"
          inert={!searching}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setSearching(false);
          }}
        >
          <BloomIcon name="search" />
          <input
            ref={input}
            type="text"
            inputMode="search"
            role="searchbox"
            aria-label="Filter my messages"
            placeholder={workspace.hasMore ? "Search loaded messages" : "Search my messages"}
            value={filter}
            onChange={(e) => change(e.target.value)}
          />
          <button
            aria-label="Close search"
            onPointerDown={(e) => e.preventDefault()}
            onClick={dismissSearch}
          >
            <BloomIcon name="close" />
          </button>
        </Surface>
      </div>
    </section>
  );
}
