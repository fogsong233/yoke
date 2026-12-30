import { t as uiText, useLocale } from "../i18n";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
  type UIEvent,
} from "react";
import { Icon } from "../ui/icons";
import { Tool, Menu } from "../ui/Tool";
import { Divider } from "./Divider";
import { other, zone, type Pane, type Dock, type Drop } from "./dock";
import { usePointerTrack } from "./gestures";
import "./dock.css";

const labels = {
  get files() {
    return uiText("files2");
  },
  get sessions() {
    return uiText("sessions");
  },
};
const hint = {
  get top() {
    return uiText("moveAbove");
  },
  get bottom() {
    return uiText("moveBelow");
  },
  get left() {
    return uiText("moveLeft");
  },
  get right() {
    return uiText("moveRight");
  },
  get merge() {
    return uiText("mergeAsTabs");
  },
};
type Body = {
  content: ReactNode;
  actions: ReactNode;
  count?: number;
  menu?: { label: string; run: () => void; disabled?: boolean }[];
};
type DropSite = { target: Pane; edge: Drop };
type List = Pane | "changes";

function useOffsets(scope: string, dock: Dock) {
  const offsets = useRef(new Map<string, Partial<Record<List, number>>>());
  const scrolls = useRef(new Map<Pane, HTMLDivElement>());
  const restored = useRef(new WeakMap<HTMLElement, { scope: string; list: List }>());
  const { files } = dock;
  useLayoutEffect(() => {
    const saved = offsets.current.get(scope);
    for (const [pane, element] of scrolls.current) {
      if (element.closest("[hidden]")) {
        restored.current.delete(element);
        continue;
      }
      const list = pane === "files" ? files : pane;
      const previous = restored.current.get(element);
      if (previous?.scope === scope && previous.list === list) continue;
      element.scrollTop = saved?.[list] ?? 0;
      restored.current.set(element, { scope, list });
    }
  });
  return (pane: Pane) => ({
    ref: (el: HTMLDivElement | null) => {
      if (el) scrolls.current.set(pane, el);
      else scrolls.current.delete(pane);
    },
    onScroll: (e: UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      if (el.closest("[hidden]")) return;
      const saved = offsets.current.get(scope) ?? {};
      saved[pane === "files" ? files : pane] = el.scrollTop;
      offsets.current.set(scope, saved);
    },
  });
}

export function DockPanels({
  dock,
  files,
  sessions,
  scope,
}: {
  dock: Dock;
  files: Body;
  sessions: Body;
  scope: string;
}) {
  useLocale();
  const { config, columns, folded } = dock;
  const merged = config.mode === "merged";
  const [drop, setDrop] = useState<DropSite>();
  const container = useRef<HTMLDivElement>(null);
  const panes = useRef(new Map<Pane, HTMLElement>());
  const [length, setLength] = useState(0);
  const [preview, setPreview] = useState<number>();
  const track = usePointerTrack(scope);
  const offsets = useOffsets(scope, dock);
  const contentId = { files: useId(), sessions: useId() };
  const grips = useRef(new Map<Pane, HTMLButtonElement>());
  const inputs = useRef(new Map<Pane, HTMLInputElement>());
  const focus = useRef<{ pane: Pane; query?: boolean }>(null);
  useLayoutEffect(() => {
    const el = container.current!;
    const measure = () => setLength(Math.max(0, (columns ? el.clientWidth : el.clientHeight) - 6));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [columns, merged]);
  useLayoutEffect(() => {
    const request = focus.current;
    if (!request) return;
    focus.current = null;
    (request.query ? inputs.current : grips.current)
      .get(request.pane)
      ?.focus({ preventScroll: true });
  });
  const ratio = preview ?? (columns ? config.x : config.y);
  const min = columns ? 166 : 70;
  const limit = length > 0 ? Math.min(0.46, Math.max(columns ? 0.2 : 0.1, min / length)) : 0.25;
  const fraction = Math.min(1 - limit, Math.max(limit, ratio));
  const split = !merged && !folded.length;
  const first = !columns && folded.length === 1 ? other(folded[0]) : config.first;
  const size = (pane: Pane) => (folded.includes(pane) ? "32px" : "minmax(0, 1fr)");
  const sizes = split
    ? `minmax(0,${fraction}fr) 6px minmax(0,${1 - fraction}fr)`
    : merged
      ? size(config.active)
      : `${size(first)} 6px ${size(other(first))}`;

  function target(event: PointerEvent, source: Pane): DropSite | undefined {
    const target = merged ? config.active : other(source);
    const bounds = panes.current.get(target)?.getBoundingClientRect();
    if (
      !bounds ||
      !bounds.width ||
      !bounds.height ||
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      return;
    const edge = zone(bounds, event.clientX, event.clientY, dock.narrow);
    return merged && edge === "merge" ? undefined : { target, edge };
  }

  function place(pane: Pane, edge: Drop) {
    focus.current = { pane };
    dock.place(pane, edge);
  }

  function start(event: ReactPointerEvent, pane: Pane) {
    let site: DropSite | undefined;
    track(
      event,
      (move) => {
        site = target(move, pane);
        setDrop(site);
      },
      (apply) => {
        setDrop(undefined);
        if (apply && site) place(pane, site.edge);
      },
    );
  }

  function choose(pane: Pane) {
    focus.current = { pane };
    if (merged) dock.select(pane);
    else dock.toggle(pane);
  }

  function grip(pane: Pane) {
    const closed = folded.includes(pane);
    const title = pane === "files" && dock.files === "changes" ? uiText("changes") : labels[pane];
    const count = pane === "files" ? files.count : sessions.count;
    return (
      <button
        type="button"
        className="dock-grip"
        key={pane}
        ref={(el) => {
          if (el) grips.current.set(pane, el);
          else grips.current.delete(pane);
        }}
        aria-label={title}
        aria-controls={contentId[pane]}
        aria-expanded={merged ? undefined : !closed}
        aria-pressed={merged ? pane === config.active : undefined}
        title={uiText("dragToArrangeParameter", { arg1: labels[pane] })}
        onPointerDown={(e) => start(e, pane)}
        onKeyDown={(e) => {
          if (!merged) return;
          const next = {
            ArrowLeft: other(pane),
            ArrowRight: other(pane),
            Home: config.first,
            End: other(config.first),
          }[e.key];
          if (!next) return;
          e.preventDefault();
          choose(next);
        }}
        onClick={() => choose(pane)}
      >
        {!merged && <Icon size={13} name={closed ? "chevron" : "chevronDown"} />}
        <span>{title}</span>
        {count != null && <small>{count}</small>}
      </button>
    );
  }

  function heading(pane: Pane, body: Body, closed: boolean) {
    const name = labels[pane];
    const filter = dock.queries[pane];
    function toggleFilter() {
      focus.current = { pane, query: filter == null };
      dock.select(pane);
      dock.filter(pane, filter != null ? undefined : "");
    }
    return (
      <div
        className="dock-heading"
        onPointerDown={(e) => {
          if (e.target instanceof Element && !e.target.closest("button, [role=menu]"))
            start(e, pane);
        }}
      >
        {merged ? (
          <>
            <Tool
              label={closed ? uiText("expandPanels") : uiText("collapsePanels")}
              aria-expanded={!closed}
              icon={closed ? "chevron" : "chevronDown"}
              onClick={() => dock.toggle(pane)}
            />
            <div className="dock-selector" role="group" aria-label={uiText("sidebarPanels")}>
              {grip(config.first)}
              {grip(other(config.first))}
            </div>
          </>
        ) : (
          grip(pane)
        )}
        <span className="spacer" />
        <div className="dock-tools">
          {body.actions}
          <Tool
            data-filter=""
            label={uiText("filterParameter", { arg1: name })}
            icon="search"
            aria-pressed={filter != null}
            onClick={toggleFilter}
          />
          <Menu
            label={uiText("parameterPanelActions", { arg1: name })}
            items={[
              ...(body.menu ?? []),
              {
                label: filter == null ? uiText("filterPanel", { name }) : "Clear filter",
                run: toggleFilter,
              },
              { label: "Stack panels", separator: true, run: () => place(config.first, "top") },
              {
                label: "Side by side",
                disabled: dock.narrow,
                run: () => place(config.first, "left"),
              },
              { label: "Merge as tabs", disabled: merged, run: () => place(pane, "merge") },
              { label: "Reverse order", run: () => dock.patch({ first: other(config.first) }) },
              { label: closed ? "Expand panel" : "Collapse panel", run: () => dock.toggle(pane) },
            ]}
          />
        </div>
      </div>
    );
  }

  function frame(pane: Pane) {
    const body = pane === "files" ? files : sessions;
    const inactive = merged && pane !== config.active;
    const closed = folded.includes(pane);
    const filter = dock.queries[pane];
    const idx = first === pane ? 1 : 3;
    const position: CSSProperties = merged
      ? {}
      : columns
        ? { gridColumn: idx, gridRow: 1 }
        : { gridRow: idx, gridColumn: 1 };
    return (
      <section
        className="dock-panel"
        key={pane}
        hidden={inactive}
        ref={(el) => {
          if (el) panes.current.set(pane, el);
          else panes.current.delete(pane);
        }}
        aria-label={merged && !inactive ? uiText("filesAndSessions") : labels[pane]}
        style={position}
        data-closed={closed}
      >
        {!inactive && heading(pane, body, closed)}
        <div className="dock-data" id={contentId[pane]} hidden={closed || inactive}>
          {filter != null && (
            <input
              className="dock-query"
              type="search"
              ref={(el) => {
                if (el) inputs.current.set(pane, el);
                else inputs.current.delete(pane);
              }}
              aria-label={uiText("filterParameter", { arg1: labels[pane] })}
              placeholder={uiText("filterParameter", { arg1: labels[pane] })}
              value={filter}
              onChange={(e) => dock.filter(pane, e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                focus.current = { pane };
                dock.filter(pane);
              }}
            />
          )}
          <div className="dock-scroll" {...offsets(pane)}>
            {body.content}
          </div>
        </div>
        {drop?.target === pane && (
          <div className="dock-target" data-edge={drop.edge}>
            {hint[drop.edge]}
          </div>
        )}
      </section>
    );
  }
  return (
    <div
      className="dock-panels"
      ref={container}
      data-columns={columns}
      data-mode={config.mode}
      style={columns ? { gridTemplateColumns: sizes } : { gridTemplateRows: sizes }}
    >
      {frame("files")}
      {frame("sessions")}
      {split && (
        <Divider
          label={columns ? uiText("resizePanelWidths") : uiText("resizePanelHeights")}
          vertical={columns}
          value={fraction * length}
          min={limit * length}
          max={(1 - limit) * length}
          reset={length * (columns ? 0.5 : 0.52)}
          onPreview={(next) => setPreview(next != null && length ? next / length : undefined)}
          onChange={(next) => {
            if (length > 0) dock.patch(columns ? { x: next / length } : { y: next / length });
          }}
        />
      )}
    </div>
  );
}
