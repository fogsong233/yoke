import { t as uiText, useLocale } from "../i18n";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/icons";
import type { Tab } from "./content";
import { arrange, type Size } from "./geometry";
import { drop, usePointerTrack, type Marker } from "./gestures";
import { Divider } from "./Divider";
import { focused, merge, resize, select, selected, type Layout } from "./model";
import { TabBar } from "./TabBar";
import type { CanvasController } from "./useCanvas";
import "./canvas.css";

export type CanvasProps = {
  canvas: CanvasController;
  label: (tab: Tab) => string;
  render: (tab: Tab) => ReactNode;
  actions?: (tab: Tab) => ReactNode;
  icon?: (tab: Tab) => ReactNode;
  onActivate?: (tab: Tab) => void;
  onReveal?: (tab: Tab) => void;
  onClose?: (removed: Tab[]) => void;
  onOpen?: () => void;
  empty?: ReactNode;
  footer?: ReactNode;
  panelMenu?: (tab: Tab) => { label: string; run: () => void; disabled?: boolean }[];
};

export function Canvas(props: CanvasProps) {
  return <Surface key={props.canvas.scope} {...props} />;
}

function Surface(props: CanvasProps) {
  useLocale();
  const { canvas, render, onActivate, onReveal, onOpen, empty } = props;
  const { layout, drag } = canvas;
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const keyboardFocus = useRef<string>(null);
  const [size, setSize] = useState<Size>(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [narrow, setNarrow] = useState(() => window.innerWidth < 760);
  const [marker, setMarker] = useState<Marker>();
  const [preview, setPreview] = useState<{ id: number; ratio: number }>();
  const track = usePointerTrack(canvas.scope, layout);
  const frame = arrange(layout, size, narrow, preview);
  const { setCompact } = canvas;
  useLayoutEffect(() => setCompact(frame.compact), [frame.compact, setCompact]);
  const lowerLeft = frame.panes.filter(({ box }) => box.left === 0).at(-1);
  // Test visibility against the last committed frame, before a tab or sidebar
  // action reveals its target. Resizing and restoring groups are not visits.
  useLayoutEffect(() => {
    const { beforeActivate } = canvas;
    beforeActivate.current = (tab) => {
      if (!frame.panes.some(({ pane }) => pane.active === tab.id)) onReveal?.(tab);
    };
    return () => {
      beforeActivate.current = null;
    };
  }, [canvas, frame.panes, onReveal]);

  useLayoutEffect(() => {
    const element = root.current!;
    function measure() {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height) setSize({ width, height });
      setNarrow(window.innerWidth < 760);
    }
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  function commit(next: Layout) {
    canvas.commit(next);
    const tab = selected(focused(next));
    if (tab && tab.id !== canvas.active) onActivate?.(tab);
  }

  useLayoutEffect(() => {
    drag.current = (event, content) => {
      if (event.pointerType === "touch" && narrow) return;
      let target: ReturnType<typeof drop>;
      track(
        event,
        (e) => {
          if (!root.current) return;
          target = drop(e, root.current, layout, size, frame, content);
          setMarker(target?.marker);
        },
        (apply) => {
          setMarker(undefined);
          if (apply && target) commit(target.layout);
        },
      );
    };
    return () => {
      drag.current = null;
    };
  });

  return (
    <div
      className="studio-canvas"
      ref={root}
      data-compact={frame.compact}
      data-maximized={layout.maximized}
    >
      {frame.panes.map(({ pane, box }) => {
        const tab = selected(pane);
        const panelId = `${id}-group-${pane.id}`;
        const focus = () => {
          if (pane.id !== layout.focus) commit(select(layout, pane));
        };
        return (
          <section
            key={pane.id}
            className="canvas-group"
            data-focused={pane.id === layout.focus}
            data-panel={tab?.kind === "panel" ? tab.panel : tab?.kind}
            aria-label={uiText("groupParameter", { arg1: canvas.panes.indexOf(pane) + 1 })}
            style={box}
          >
            <TabBar
              {...props}
              pane={pane}
              compact={frame.compact}
              size={size}
              commit={commit}
              panelId={panelId}
              keyboardFocus={keyboardFocus}
            />
            <div
              className="canvas-content"
              id={panelId}
              key={tab?.kind === "chat" ? JSON.stringify([tab.id, tab.owner]) : tab?.id}
              data-kind={tab?.kind}
              role="tabpanel"
              aria-label={tab ? props.label(tab) : uiText("emptyGroup")}
              onPointerDownCapture={focus}
              onFocusCapture={focus}
            >
              {tab ? (
                render(tab)
              ) : (
                <div className="canvas-empty">
                  {empty ?? (
                    <>
                      <Icon name="split" size={26} />
                      {onOpen && (
                        <button type="button" onClick={onOpen}>
                          {uiText("openFileOrConversation")}
                        </button>
                      )}
                    </>
                  )}
                  {layout.root.kind === "split" && (
                    <button type="button" onClick={() => commit(merge(layout, pane))}>
                      {uiText("mergeGroup")}
                    </button>
                  )}
                </div>
              )}
            </div>
            {pane === lowerLeft?.pane &&
              (!layout.maximized || tab?.kind === "panel") &&
              (!frame.compact || tab?.kind === "panel") &&
              props.footer}
          </section>
        );
      })}
      {frame.dividers.map(({ split, box, value, min, max, length }) => (
        <Divider
          key={split.id}
          className="canvas-divider"
          label={uiText("resizeGroups")}
          vertical={split.axis === "x"}
          style={box}
          value={value}
          min={min}
          max={max}
          reset={length / 2}
          onPreview={(next) =>
            setPreview(next === undefined ? undefined : { id: split.id, ratio: next / length })
          }
          onChange={(next) => canvas.commit(resize(layout, split, next / length, length))}
        />
      ))}
      {marker && (
        <div
          className="canvas-drop"
          data-insert={marker.insert}
          style={{ left: marker.left, top: marker.top, width: marker.width, height: marker.height }}
        />
      )}
    </div>
  );
}
