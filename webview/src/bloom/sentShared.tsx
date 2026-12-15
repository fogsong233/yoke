import { Surface } from "../ui/Surface";
import type { ComponentPropsWithoutRef } from "react";
import { BloomIcon } from "./Art";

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

export const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
export function hasLandingSpace(chat: HTMLElement) {
  return !!(
    chat.style.getPropertyValue("--landing-after") ||
    chat.style.getPropertyValue("--landing-before")
  );
}

// At either end of a transcript an exact landing can need space outside its
// natural scroll range. Discard it once it has scrolled out of sight.
export function trimLanding(chat: HTMLElement, reset = false) {
  const before = parseFloat(chat.style.getPropertyValue("--landing-before"));
  const after = parseFloat(chat.style.getPropertyValue("--landing-after"));
  if (before && (reset || chat.scrollTop >= before)) {
    const next = chat.scrollTop - before;
    chat.style.removeProperty("--landing-before");
    chat.scrollTop = Math.max(0, next);
  }
  if (after && (reset || chat.scrollHeight - chat.scrollTop - chat.clientHeight >= after)) {
    chat.style.removeProperty("--landing-after");
  }
}
export function sentDestination(chat: HTMLElement, id: string, card: HTMLElement, desktop = false) {
  const bubble = document.getElementById("msg-" + id)?.querySelector<HTMLElement>(".message-body");
  if (!bubble || !chat.contains(bubble)) return;
  const origin = card.getBoundingClientRect();
  const align = () => {
    if (desktop) trimLanding(chat, true);
    const box = chat.getBoundingClientRect();
    const current = bubble.getBoundingClientRect();
    const y = Math.max(box.top, Math.min(origin.top, box.bottom - Math.min(44, current.height)));
    const next = chat.scrollTop + current.top - y;
    const max = chat.scrollHeight - chat.clientHeight;
    if (desktop && next < 0) {
      chat.style.setProperty("--landing-before", -next + "px");
    } else if (desktop && next > max) {
      const end = chat.lastElementChild?.getBoundingClientRect();
      const slack = max === 0 && end ? Math.max(0, box.bottom - end.bottom) : 0;
      chat.style.setProperty("--landing-after", next - max + slack + "px");
    }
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
