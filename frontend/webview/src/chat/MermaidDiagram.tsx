import { t as uiText, useLocale } from "../i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  layoutMermaidDiagram,
  parseMermaidDiagram,
  type DiagramLayout,
  type LayoutNode,
} from "./mermaidFlow";
import { copyText } from "./clipboard";
import "./mermaid.css";

function NodeShapeSvg({ item }: { item: LayoutNode }) {
  const { x, y, width, height, node } = item;
  const left = x - width / 2;
  const top = y - height / 2;
  const style = node.style;
  const common = {
    className: `mmd-shape mmd-shape-${node.shape}`,
    ...(style?.fill
      ? { style: { fill: style.fill, stroke: style.stroke } }
      : style?.stroke
        ? { style: { stroke: style.stroke } }
        : {}),
  };

  switch (node.shape) {
    case "state-start":
      return <circle cx={x} cy={y} r={width / 2} className="mmd-state-dot" />;
    case "state-end":
      return (
        <g>
          <circle cx={x} cy={y} r={width / 2} className="mmd-state-ring" />
          <circle cx={x} cy={y} r={width / 2 - 4} className="mmd-state-dot" />
        </g>
      );
    case "diamond": {
      const pts = `${x},${top} ${left + width},${y} ${x},${top + height} ${left},${y}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case "hexagon": {
      const inset = Math.min(18, width * 0.16);
      const pts = [
        `${left + inset},${top}`,
        `${left + width - inset},${top}`,
        `${left + width},${y}`,
        `${left + width - inset},${top + height}`,
        `${left + inset},${top + height}`,
        `${left},${y}`,
      ].join(" ");
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case "parallelogram": {
      const skew = Math.min(16, width * 0.14);
      const pts = [
        `${left + skew},${top}`,
        `${left + width},${top}`,
        `${left + width - skew},${top + height}`,
        `${left},${top + height}`,
      ].join(" ");
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case "asymmetric": {
      const notch = Math.min(14, width * 0.12);
      const pts = [
        `${left},${top}`,
        `${left + width},${top}`,
        `${left + width},${top + height}`,
        `${left},${top + height}`,
        `${left + notch},${y}`,
      ].join(" ");
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case "circle":
      return <circle cx={x} cy={y} r={width / 2} {...common} />;
    case "double-circle":
      return (
        <g>
          <circle cx={x} cy={y} r={width / 2} {...common} />
          <circle cx={x} cy={y} r={Math.max(4, width / 2 - 4)} className="mmd-inner-stroke" />
        </g>
      );
    case "stadium":
      return <rect x={left} y={top} width={width} height={height} rx={height / 2} {...common} />;
    case "subroutine":
      return (
        <g>
          <rect x={left} y={top} width={width} height={height} rx={6} {...common} />
          <line
            x1={left + 8}
            y1={top}
            x2={left + 8}
            y2={top + height}
            className="mmd-inner-stroke"
          />
          <line
            x1={left + width - 8}
            y1={top}
            x2={left + width - 8}
            y2={top + height}
            className="mmd-inner-stroke"
          />
        </g>
      );
    case "cylinder": {
      const ry = 7;
      const body = `M ${left} ${top + ry} A ${width / 2} ${ry} 0 0 1 ${left + width} ${top + ry} L ${left + width} ${top + height - ry} A ${width / 2} ${ry} 0 0 1 ${left} ${top + height - ry} Z`;
      const lid = `M ${left} ${top + ry} A ${width / 2} ${ry} 0 0 0 ${left + width} ${top + ry}`;
      return (
        <g>
          <path d={body} {...common} />
          <path d={lid} className="mmd-inner-stroke" fill="none" />
        </g>
      );
    }
    case "rounded":
      return <rect x={left} y={top} width={width} height={height} rx={12} {...common} />;
    case "rect":
    default:
      return <rect x={left} y={top} width={width} height={height} rx={7} {...common} />;
  }
}

function DiagramSvg({
  layout,
  markerId,
  svgRef,
}: {
  layout: DiagramLayout;
  markerId: string;
  svgRef?: React.RefObject<SVGSVGElement | null>;
}) {
  useLocale();
  const arrowEndId = `${markerId}-end`;
  const arrowStartId = `${markerId}-start`;
  return (
    <svg
      ref={svgRef}
      className="mmd-svg"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      role="img"
      aria-label={layout.kind === "state" ? uiText("stateDiagram") : uiText("flowchartDiagram")}
    >
      <defs>
        <marker
          id={arrowEndId}
          viewBox="0 0 10 10"
          refX="8.4"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.5 L 8.8 5 L 1 8.5 z" className="mmd-arrowhead" />
        </marker>
        <marker
          id={arrowStartId}
          viewBox="0 0 10 10"
          refX="1.6"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 9 1.5 L 1.2 5 L 9 8.5 z" className="mmd-arrowhead" />
        </marker>
      </defs>

      {/* Subgraph containers */}
      {layout.subgraphs.map((sg) => (
        <g key={sg.subgraph.id} className="mmd-subgraph">
          <rect
            x={sg.x}
            y={sg.y}
            width={sg.width}
            height={sg.height}
            rx={10}
            className="mmd-subgraph-box"
          />
          <text x={sg.x + 12} y={sg.y + 19} className="mmd-subgraph-title">
            {sg.subgraph.title}
          </text>
        </g>
      ))}

      {/* Edges */}
      {layout.edges.map((item) => (
        <g key={item.edge.id} className="mmd-edge">
          <path
            d={item.path}
            className={`mmd-edge-path mmd-edge-${item.edge.style}`}
            markerEnd={item.edge.arrowEnd ? `url(#${arrowEndId})` : undefined}
            markerStart={item.edge.arrowStart ? `url(#${arrowStartId})` : undefined}
          />
        </g>
      ))}

      {/* Nodes */}
      {layout.nodes.map((item) => {
        const lineH = 19;
        const count = item.lines.length;
        const totalH = count * lineH;
        const firstY = item.y - totalH / 2 + 13.5;
        return (
          <g key={item.node.id} className="mmd-node" data-node-id={item.node.id}>
            <NodeShapeSvg item={item} />
            {count > 0 && (
              <text
                x={item.x}
                y={firstY}
                textAnchor="middle"
                className="mmd-node-text"
                style={item.node.style?.color ? { fill: item.node.style.color } : undefined}
              >
                {item.lines.map((line, i) => (
                  <tspan
                    key={i}
                    x={item.x}
                    y={firstY + i * lineH}
                    className={i === 0 ? "mmd-node-title" : "mmd-node-detail"}
                  >
                    {line}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}

      {/* Edge label pills drawn above edges & nodes for crisp legibility */}
      {layout.edges.map((item) => {
        if (!item.labelPos || !item.labelSize || !item.labelLines?.length) return null;
        const { x, y } = item.labelPos;
        const { width, height } = item.labelSize;
        const lineH = 16;
        const firstY = y - (item.labelLines.length * lineH) / 2 + 12;
        return (
          <g key={`${item.edge.id}-lbl`} className="mmd-edge-label">
            <rect
              x={x - width / 2}
              y={y - height / 2}
              width={width}
              height={height}
              rx={height / 2}
              className="mmd-edge-pill"
            />
            <text x={x} y={firstY} textAnchor="middle" className="mmd-edge-text">
              {item.labelLines.map((line, i) => (
                <tspan key={i} x={x} y={firstY + i * lineH}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function MermaidDiagram({
  source,
  fallback,
}: {
  source: string;
  fallback: React.ReactNode;
}) {
  useLocale();
  const [view, setView] = useState<"diagram" | "source">("diagram");
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);
  const markerBase = useId().replace(/:/g, "");
  const svgRef = useRef<SVGSVGElement | null>(null);

  const layout = useMemo(() => {
    const parsed = parseMermaidDiagram(source);
    return parsed ? layoutMermaidDiagram(parsed) : null;
  }, [source]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setExpanded(false);
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(3, Number((z + 0.2).toFixed(2))));
      } else if (e.key === "-") {
        setZoom((z) => Math.max(0.4, Number((z - 0.2).toFixed(2))));
      } else if (e.key === "0") {
        setZoom(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  if (!layout) return <>{fallback}</>;

  const title =
    layout.kind === "state"
      ? uiText("stateDiagram2")
      : uiText("flowchartDirection", { direction: layout.direction });

  const copySource = () => {
    void copyText(source).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="code-block mmd-block" data-view={view}>
      <div className="code-block-head mmd-head">
        <span>{title}</span>
        <div className="mmd-head-actions">
          <div className="mmd-seg" role="group" aria-label={uiText("diagramView")}>
            <button
              type="button"
              aria-pressed={view === "diagram"}
              onClick={() => setView("diagram")}
            >
              {uiText("diagram")}
            </button>
            <button
              type="button"
              aria-pressed={view === "source"}
              onClick={() => setView("source")}
            >
              {uiText("source")}
            </button>
          </div>
          {view === "diagram" && (
            <button
              type="button"
              aria-label={uiText("expandDiagram")}
              title={uiText("expandDiagram")}
              onClick={() => {
                setZoom(1);
                setExpanded(true);
              }}
            >
              {uiText("expand")}
            </button>
          )}
          <button type="button" className="copy-btn" onClick={copySource}>
            {copied ? uiText("copied") : uiText("copy")}
          </button>
        </div>
      </div>

      {view === "diagram" ? (
        <div
          className="mmd-canvas"
          tabIndex={0}
          onDoubleClick={() => {
            setZoom(1);
            setExpanded(true);
          }}
        >
          <DiagramSvg layout={layout} markerId={`inline-${markerBase}`} svgRef={svgRef} />
        </div>
      ) : (
        <div className="code-overflow">
          <pre tabIndex={0}>
            <code>{source}</code>
          </pre>
        </div>
      )}

      {expanded &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="mmd-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(e) => {
              if (e.target === e.currentTarget) setExpanded(false);
            }}
          >
            <div className="mmd-lightbox-panel">
              <header className="mmd-lightbox-head">
                <strong>{title}</strong>
                <div className="mmd-lightbox-tools">
                  <button
                    type="button"
                    aria-label={uiText("zoomOut")}
                    onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.2).toFixed(2))))}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("resetZoom")}
                    onClick={() => setZoom(1)}
                    className="mmd-zoom-readout"
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("zoomIn")}
                    onClick={() => setZoom((z) => Math.min(3, Number((z + 0.2).toFixed(2))))}
                  >
                    +
                  </button>
                  <button type="button" onClick={copySource}>
                    {copied ? uiText("copied") : uiText("copy")}
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("closeDiagram")}
                    onClick={() => setExpanded(false)}
                  >
                    {uiText("close")}
                  </button>
                </div>
              </header>
              <div className="mmd-lightbox-body">
                <div
                  className="mmd-lightbox-stage"
                  style={{
                    width: `${Math.round(layout.width * zoom)}px`,
                    height: `${Math.round(layout.height * zoom)}px`,
                  }}
                >
                  <DiagramSvg layout={layout} markerId={`modal-${markerBase}`} />
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
