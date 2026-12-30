import { t as uiText, useLocale } from "../i18n";
import {
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useTransient } from "../core/navigation";
import { useOverlayDismiss } from "../workspace/dialogs";

export function keepTabWithin(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || event.defaultPrevented || event.nativeEvent.isComposing) return;
  const container = event.currentTarget;
  const controls = Array.from(
    container.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, a[href], summary, [tabindex]",
    ),
  ).filter(
    (node) =>
      node.tabIndex >= 0 &&
      !node.matches(":disabled,input[type=hidden]") &&
      !node.closest("[hidden],[inert]") &&
      node.checkVisibility?.() !== false,
  );
  const first = controls[0] ?? container;
  const last = controls.at(-1) ?? first;
  const edge = event.shiftKey ? first : last;
  if (document.activeElement === edge || document.activeElement === container) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export function Dialog({
  label,
  onClose,
  initialFocus,
  className = "",
  transient = true,
  children,
}: {
  label: string;
  onClose: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  transient?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const backdrop = useOverlayDismiss(onClose);
  useTransient(onClose, transient);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    (initialFocus?.current ?? ref.current)?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, [initialFocus]);
  return (
    <div className="ui-modal-backdrop" {...backdrop}>
      <div
        className={`ui-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        ref={ref}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          keepTabWithin(event);
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function Popover({
  anchor,
  bounds,
  below,
  above,
  menu,
  label,
  className = "",
  onClose,
  children,
}: {
  anchor: HTMLElement;
  bounds?: HTMLElement;
  below?: HTMLElement;
  above?: boolean;
  menu?: boolean;
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useTransient(onClose, !menu);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const position = () => {
      const target = anchor.getBoundingClientRect();
      const area = bounds?.getBoundingClientRect();
      const left = (area?.left ?? 0) + 6;
      const right = (area?.right ?? window.innerWidth) - 6;
      const bottom =
        Math.min(area?.bottom ?? window.innerHeight, above ? target.top : Infinity) - 6;
      const top = (below?.getBoundingClientRect().bottom ?? 0) + 6;
      element.style.maxWidth = Math.max(0, right - left) + "px";
      element.style.maxHeight = Math.max(0, bottom - top) + "px";
      const x = menu || above ? target.left : target.right + 10;
      const y = above
        ? bottom - element.offsetHeight
        : menu
          ? top
          : target.bottom - element.offsetHeight;
      element.style.left =
        Math.round(Math.max(left, Math.min(x, right - element.offsetWidth))) + "px";
      element.style.top =
        Math.round(Math.max(top, Math.min(y, bottom - element.offsetHeight))) + "px";
    };
    position();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    observer?.observe(element);
    if (above) observer?.observe(anchor);
    if (bounds) observer?.observe(bounds);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    const previous = document.activeElement;
    const first = element.querySelector<HTMLElement>(
      menu ? "[role=menuitem]:enabled" : "button:enabled",
    );
    (first ?? element).focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !element.contains(event.target) &&
        !anchor.contains(event.target)
      )
        close.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      if (element.contains(document.activeElement)) {
        if (menu && anchor.isConnected) anchor.focus({ preventScroll: true });
        else if (previous instanceof HTMLElement && previous.isConnected)
          previous.focus({ preventScroll: true });
      }
    };
  }, [anchor, below, bounds, menu, above]);
  return (
    <div
      className={`ui-popover ${className}`}
      role={menu ? "menu" : "dialog"}
      aria-label={label}
      tabIndex={-1}
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
        if (!menu) return;
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:enabled"),
        );
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = {
          ArrowDown: (index + 1) % items.length,
          ArrowUp: (index - 1 + items.length) % items.length,
          Home: 0,
          End: items.length - 1,
        }[event.key];
        if (next !== undefined) {
          event.preventDefault();
          items[next]?.focus();
        }
        if (event.key === "Tab") onClose();
      }}
    >
      {children}
    </div>
  );
}

export function ContextMenu({
  items,
  ...props
}: Omit<Parameters<typeof Popover>[0], "children" | "menu"> & {
  items: readonly {
    key?: string;
    label: string;
    run: () => void;
    disabled?: boolean;
    separator?: boolean;
  }[];
}) {
  const id = useId();
  return (
    <Popover {...props} menu className="ui-context-menu">
      {items.map((item, index) => (
        <div role="none" key={item.key ?? item.label}>
          {item.separator && <div className="menu-rule" role="separator" />}
          <button
            id={`${id}-${index}`}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            onClick={() => {
              props.onClose();
              item.run();
            }}
          >
            {item.label}
          </button>
        </div>
      ))}
    </Popover>
  );
}

export function Toasts({
  items,
}: {
  items: readonly { text: string; error?: boolean; dismiss: () => void }[];
}) {
  useLocale();
  if (!items.length) return null;
  return (
    <div className="ui-toasts">
      {items.map((item) => (
        <div className="ui-toast" key={item.text} role={item.error ? "alert" : "status"}>
          <span>{item.text}</span>
          <button type="button" aria-label={uiText("dismissNotification")} onClick={item.dismiss}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
