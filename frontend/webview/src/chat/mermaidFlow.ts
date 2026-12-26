// Pure-TypeScript Mermaid Flowchart & State Diagram parser + Sugiyama layered
// DAG layout engine. Zero DOM or external dependencies: produces deterministic
// geometry ready for React JSX <svg> rendering with CJK-accurate text sizing.

export type DiagramKind = "flowchart" | "state";
export type FlowDirection = "TD" | "TB" | "BT" | "LR" | "RL";

export type NodeShape =
  | "rect"
  | "rounded"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "circle"
  | "double-circle"
  | "diamond"
  | "hexagon"
  | "parallelogram"
  | "asymmetric"
  | "state-start"
  | "state-end";

export type EdgeStyle = "solid" | "dotted" | "thick";

export interface NodeStyleOverride {
  fill?: string;
  stroke?: string;
  color?: string;
}

export interface MermaidNode {
  id: string;
  label: string;
  lines: string[];
  shape: NodeShape;
  className?: string;
  style?: NodeStyleOverride;
  subgraphId?: string;
  order: number;
}

export interface MermaidEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  labelLines?: string[];
  style: EdgeStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  order: number;
}

export interface MermaidSubgraph {
  id: string;
  title: string;
  parentId?: string;
  nodeIds: string[];
}

export interface ParsedMermaid {
  kind: DiagramKind;
  direction: FlowDirection;
  nodes: MermaidNode[];
  edges: MermaidEdge[];
  subgraphs: MermaidSubgraph[];
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutNode {
  node: MermaidNode;
  x: number; // center X
  y: number; // center Y
  width: number;
  height: number;
  lines: string[];
  rank: number;
}

export interface LayoutEdge {
  edge: MermaidEdge;
  points: Point[];
  path: string;
  labelPos?: Point;
  labelSize?: { width: number; height: number };
  labelLines?: string[];
  isBackEdge: boolean;
}

export interface LayoutSubgraph {
  subgraph: MermaidSubgraph;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramLayout {
  kind: DiagramKind;
  direction: FlowDirection;
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  subgraphs: LayoutSubgraph[];
}

export type TextMeasureFn = (text: string, fontSize: number, bold: boolean) => number;

const FLOW_HEADER = /^(?:flowchart|graph)\s+(TB|TD|BT|RL|LR)\b/i;
const STATE_HEADER = /^stateDiagram(?:-v2)?\b/i;
const SAFE_COLOR = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|[a-zA-Z]{3,24})$/;

export function detectMermaidDiagram(source: string, language?: string): DiagramKind | null {
  const lang = language?.trim().toLowerCase();
  const explicit = lang === "mermaid" || lang === "mmd" || lang === "flowchart";
  if (!explicit && lang) return null;
  const first = firstCodeLine(source);
  if (!first) return null;
  if (FLOW_HEADER.test(first)) return "flowchart";
  if (STATE_HEADER.test(first)) return "state";
  return null;
}

function firstCodeLine(source: string): string | null {
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("%%")) continue;
    return line;
  }
  return null;
}

export function decodeMermaidLabel(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1).replace(/\\"/g, '"').replace(/""/g, '"');
  } else if (s.length >= 2 && s.startsWith("`") && s.endsWith("`")) {
    s = s.slice(1, -1);
  }
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/\\n/g, "\n");
  s = s.replace(/<\/?(?:b|strong|i|em|code|small|span|u|s|sub|sup)\b[^>]*>/gi, "");
  s = decodeHtmlEntities(s);
  return s
    .split("\n")
    .map((line) => line.trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join("\n")
    .trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&(?:lt|gt|amp|quot|apos|nbsp);/gi, (entity) => {
      switch (entity.toLowerCase()) {
        case "&lt;":
          return "<";
        case "&gt;":
          return ">";
        case "&amp;":
          return "&";
        case "&quot;":
          return '"';
        case "&apos;":
          return "'";
        case "&nbsp;":
          return " ";
        default:
          return entity;
      }
    });
}

function stripLineComment(line: string): string {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") {
      inQuote = !inQuote;
    } else if (!inQuote && ch === "%" && line[i + 1] === "%") {
      return line.slice(0, i);
    }
  }
  return line;
}

// Split statements on `;` only when outside quotes, brackets, and HTML entities (`&lt;`).
function splitStatements(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inQuote = false;
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === "[" || ch === "(" || ch === "{") depth++;
    else if ((ch === "]" || ch === ")" || ch === "}") && depth > 0) depth--;
    else if (ch === ";" && depth === 0) {
      const before = line.slice(Math.max(start, i - 10), i);
      if (/&(?:#x?[0-9a-fA-F]+|[a-zA-Z]+)$/.test(before)) continue;
      const part = line.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const rest = line.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

function parseStyleProps(spec: string): NodeStyleOverride {
  const out: NodeStyleOverride = {};
  for (const part of spec.split(",")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (!SAFE_COLOR.test(val)) continue;
    if (key === "fill") out.fill = val;
    else if (key === "stroke") out.stroke = val;
    else if (key === "color") out.color = val;
  }
  return out;
}

export function parseMermaidDiagram(source: string): ParsedMermaid | null {
  const rawLines = source.split(/\r?\n/);
  let headerIdx = -1;
  let kind: DiagramKind | null = null;
  let direction: FlowDirection = "TD";

  for (let i = 0; i < rawLines.length; i++) {
    const cleaned = stripLineComment(rawLines[i]).trim();
    if (!cleaned) continue;
    const flow = FLOW_HEADER.exec(cleaned);
    if (flow) {
      kind = "flowchart";
      direction = flow[1].toUpperCase() as FlowDirection;
      headerIdx = i;
      break;
    }
    if (STATE_HEADER.test(cleaned)) {
      kind = "state";
      direction = "TD";
      headerIdx = i;
      break;
    }
    return null;
  }
  if (!kind || headerIdx < 0) return null;

  const restLines = rawLines.slice(headerIdx + 1);
  if (kind === "state") return parseStateDiagram(restLines);
  return parseFlowchart(direction, restLines);
}

interface ParsedNodeToken {
  id: string;
  label?: string;
  shape?: NodeShape;
  className?: string;
  next: number;
}

const NODE_ID_RE = /^[\p{L}\p{N}_.-]+/u;

const SHAPE_DELIMS: ReadonlyArray<{ open: string; close: string; shape: NodeShape }> = [
  { open: "(((", close: ")))", shape: "double-circle" },
  { open: "((", close: "))", shape: "circle" },
  { open: "([", close: "])", shape: "stadium" },
  { open: "[[", close: "]]", shape: "subroutine" },
  { open: "[(", close: ")]", shape: "cylinder" },
  { open: "{{", close: "}}", shape: "hexagon" },
  { open: "[/", close: "/]", shape: "parallelogram" },
  { open: "[\\", close: "\\]", shape: "parallelogram" },
  { open: "[/", close: "\\]", shape: "parallelogram" },
  { open: "[\\", close: "/]", shape: "parallelogram" },
  { open: "[", close: "]", shape: "rect" },
  { open: "(", close: ")", shape: "rounded" },
  { open: "{", close: "}", shape: "diamond" },
  { open: ">", close: "]", shape: "asymmetric" },
];

function parseNodeToken(stmt: string, start: number): ParsedNodeToken | null {
  let pos = start;
  while (pos < stmt.length && /\s/.test(stmt[pos])) pos++;
  const idMatch = NODE_ID_RE.exec(stmt.slice(pos));
  if (!idMatch) return null;
  const id = idMatch[0];
  pos += id.length;

  let label: string | undefined;
  let shape: NodeShape | undefined;

  for (const delim of SHAPE_DELIMS) {
    if (!stmt.startsWith(delim.open, pos)) continue;
    const innerStart = pos + delim.open.length;
    const found = findClosingDelim(stmt, innerStart, delim.open, delim.close);
    if (found < 0) return null;
    label = decodeMermaidLabel(stmt.slice(innerStart, found));
    shape = delim.shape;
    pos = found + delim.close.length;
    break;
  }

  let className: string | undefined;
  if (stmt.startsWith(":::", pos)) {
    const cls = /^[A-Za-z0-9_-]+/.exec(stmt.slice(pos + 3));
    if (cls) {
      className = cls[0];
      pos += 3 + cls[0].length;
    }
  }

  return { id, label, shape, className, next: pos };
}

function findClosingDelim(stmt: string, start: number, open: string, close: string): number {
  let pos = start;
  while (pos < stmt.length && /\s/.test(stmt[pos])) pos++;
  if (stmt[pos] === '"') {
    pos++;
    while (pos < stmt.length) {
      if (stmt[pos] === "\\") {
        pos += 2;
        continue;
      }
      if (stmt[pos] === '"') {
        if (stmt[pos + 1] === '"') {
          pos += 2;
          continue;
        }
        pos++;
        while (pos < stmt.length && /\s/.test(stmt[pos])) pos++;
        if (stmt.startsWith(close, pos)) return pos;
        return -1;
      }
      pos++;
    }
    return -1;
  }
  let nested = 0;
  const openCh = open.length === 1 ? open : "";
  const closeCh = close.length === 1 ? close : "";
  for (let i = start; i < stmt.length; i++) {
    if (openCh && openCh !== ">" && stmt[i] === openCh) {
      nested++;
      continue;
    }
    if (nested > 0 && closeCh && stmt[i] === closeCh) {
      nested--;
      continue;
    }
    if (nested === 0 && stmt.startsWith(close, i)) return i;
  }
  return -1;
}

interface ParsedEdgeToken {
  style: EdgeStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  label?: string;
  next: number;
}

const EDGE_TEXT_PATTERNS: ReadonlyArray<{
  re: RegExp;
  style: EdgeStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
}> = [
  // Solid labeled: -- "label" --> / -- label --> / <-- label -->
  { re: /^<--\s+("[^"]*"|.+?)\s+-->/, style: "solid", arrowStart: true, arrowEnd: true },
  { re: /^--\s+("[^"]*"|.+?)\s+-+>/, style: "solid", arrowStart: false, arrowEnd: true },
  { re: /^--\s+("[^"]*"|.+?)\s+---*/, style: "solid", arrowStart: false, arrowEnd: false },
  // Dotted labeled: -. "label" .-> / -. label .->
  { re: /^<-\.\s+("[^"]*"|.+?)\s+\.->/, style: "dotted", arrowStart: true, arrowEnd: true },
  { re: /^-\.\s+("[^"]*"|.+?)\s+\.-+>/, style: "dotted", arrowStart: false, arrowEnd: true },
  { re: /^-\.\s+("[^"]*"|.+?)\s+\.-+/, style: "dotted", arrowStart: false, arrowEnd: false },
  // Thick labeled: == "label" ==> / == label ==>
  { re: /^<==\s+("[^"]*"|.+?)\s+==>/, style: "thick", arrowStart: true, arrowEnd: true },
  { re: /^==\s+("[^"]*"|.+?)\s+==+>/, style: "thick", arrowStart: false, arrowEnd: true },
  { re: /^==\s+("[^"]*"|.+?)\s+===*/, style: "thick", arrowStart: false, arrowEnd: false },
];

const EDGE_SIMPLE_PATTERNS: ReadonlyArray<{
  re: RegExp;
  style: EdgeStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
}> = [
  { re: /^<-\.+->/, style: "dotted", arrowStart: true, arrowEnd: true },
  { re: /^-\.+->/, style: "dotted", arrowStart: false, arrowEnd: true },
  { re: /^-\.+-/, style: "dotted", arrowStart: false, arrowEnd: false },
  { re: /^<==+>/, style: "thick", arrowStart: true, arrowEnd: true },
  { re: /^==+>/, style: "thick", arrowStart: false, arrowEnd: true },
  { re: /^===+/, style: "thick", arrowStart: false, arrowEnd: false },
  { re: /^<--+>/, style: "solid", arrowStart: true, arrowEnd: true },
  { re: /^--+>/, style: "solid", arrowStart: false, arrowEnd: true },
  { re: /^--+[ox]/, style: "solid", arrowStart: false, arrowEnd: false },
  { re: /^[ox]--+[ox]/, style: "solid", arrowStart: false, arrowEnd: false },
  { re: /^---+/, style: "solid", arrowStart: false, arrowEnd: false },
];

function parseEdgeToken(stmt: string, start: number): ParsedEdgeToken | null {
  let pos = start;
  while (pos < stmt.length && /\s/.test(stmt[pos])) pos++;
  const slice = stmt.slice(pos);

  for (const pat of EDGE_TEXT_PATTERNS) {
    const m = pat.re.exec(slice);
    if (m) {
      return {
        style: pat.style,
        arrowStart: pat.arrowStart,
        arrowEnd: pat.arrowEnd,
        label: decodeMermaidLabel(m[1]),
        next: pos + m[0].length,
      };
    }
  }

  for (const pat of EDGE_SIMPLE_PATTERNS) {
    const m = pat.re.exec(slice);
    if (!m) continue;
    let next = pos + m[0].length;
    let label: string | undefined;
    let look = next;
    while (look < stmt.length && /\s/.test(stmt[look])) look++;
    if (stmt[look] === "|") {
      const endPipe = stmt.indexOf("|", look + 1);
      if (endPipe > look) {
        label = decodeMermaidLabel(stmt.slice(look + 1, endPipe));
        next = endPipe + 1;
      }
    }
    return {
      style: pat.style,
      arrowStart: pat.arrowStart,
      arrowEnd: pat.arrowEnd,
      label: label || undefined,
      next,
    };
  }
  return null;
}

function parseNodeGroup(stmt: string, start: number): { tokens: ParsedNodeToken[]; next: number } {
  const tokens: ParsedNodeToken[] = [];
  let pos = start;
  const first = parseNodeToken(stmt, pos);
  if (!first) return { tokens, next: pos };
  tokens.push(first);
  pos = first.next;
  while (pos < stmt.length) {
    let look = pos;
    while (look < stmt.length && /\s/.test(stmt[look])) look++;
    if (stmt[look] !== "&") break;
    const another = parseNodeToken(stmt, look + 1);
    if (!another) break;
    tokens.push(another);
    pos = another.next;
  }
  return { tokens, next: pos };
}

function parseFlowchart(direction: FlowDirection, rawLines: string[]): ParsedMermaid | null {
  const nodes = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];
  const subgraphs: MermaidSubgraph[] = [];
  const subgraphStack: MermaidSubgraph[] = [];
  const classDefs = new Map<string, NodeStyleOverride>();
  const classAssigns: Array<{ ids: string[]; cls: string }> = [];
  const inlineStyles = new Map<string, NodeStyleOverride>();
  let nodeOrder = 0;
  let edgeOrder = 0;
  let subgraphSeq = 0;

  const upsertNode = (tok: ParsedNodeToken): MermaidNode => {
    const activeSub = subgraphStack.at(-1)?.id;
    const existing = nodes.get(tok.id);
    if (existing) {
      if (tok.label !== undefined) {
        existing.label = tok.label || tok.id;
        existing.lines = existing.label.split("\n");
      }
      if (tok.shape !== undefined) existing.shape = tok.shape;
      if (tok.className) existing.className = tok.className;
      if (activeSub && !existing.subgraphId) {
        existing.subgraphId = activeSub;
        subgraphStack.at(-1)!.nodeIds.push(tok.id);
      }
      return existing;
    }
    const label = tok.label && tok.label.length > 0 ? tok.label : tok.id;
    const created: MermaidNode = {
      id: tok.id,
      label,
      lines: label.split("\n"),
      shape: tok.shape ?? "rect",
      className: tok.className,
      subgraphId: activeSub,
      order: nodeOrder++,
    };
    nodes.set(tok.id, created);
    if (activeSub) subgraphStack.at(-1)!.nodeIds.push(tok.id);
    return created;
  };

  for (const rawLine of rawLines) {
    const noComment = stripLineComment(rawLine).trim();
    if (!noComment) continue;
    for (const stmt of splitStatements(noComment)) {
      if (!stmt) continue;
      if (/^direction\s+(TB|TD|BT|RL|LR)\b/i.test(stmt)) continue;
      if (/^(?:linkStyle|click|accTitle|accDescr)\b/i.test(stmt)) continue;

      const subMatch = /^subgraph\s+(.+)$/i.exec(stmt);
      if (subMatch) {
        const rest = subMatch[1].trim();
        let id = `sg_${subgraphSeq++}`;
        let title = rest;
        const bracketed = /^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/.exec(rest);
        if (bracketed) {
          id = bracketed[1];
          title = decodeMermaidLabel(bracketed[2]);
        } else {
          title = decodeMermaidLabel(rest);
        }
        const sg: MermaidSubgraph = {
          id,
          title: title || id,
          parentId: subgraphStack.at(-1)?.id,
          nodeIds: [],
        };
        subgraphs.push(sg);
        subgraphStack.push(sg);
        continue;
      }

      if (/^end$/i.test(stmt)) {
        subgraphStack.pop();
        continue;
      }

      const classDefMatch = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(stmt);
      if (classDefMatch) {
        classDefs.set(classDefMatch[1], parseStyleProps(classDefMatch[2]));
        continue;
      }

      const classMatch = /^class\s+([A-Za-z0-9_,.-]+)\s+([A-Za-z0-9_-]+)$/i.exec(stmt);
      if (classMatch) {
        classAssigns.push({
          ids: classMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          cls: classMatch[2],
        });
        continue;
      }

      const styleMatch = /^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/i.exec(stmt);
      if (styleMatch) {
        inlineStyles.set(styleMatch[1], parseStyleProps(styleMatch[2]));
        continue;
      }

      // Node or chain of edges
      const firstGroup = parseNodeGroup(stmt, 0);
      if (firstGroup.tokens.length === 0) continue;
      let leftNodes = firstGroup.tokens.map(upsertNode);
      let pos = firstGroup.next;
      while (pos < stmt.length) {
        const edgeTok = parseEdgeToken(stmt, pos);
        if (!edgeTok) break;
        const rightGroup = parseNodeGroup(stmt, edgeTok.next);
        if (rightGroup.tokens.length === 0) break;
        const rightNodes = rightGroup.tokens.map(upsertNode);
        for (const u of leftNodes) {
          for (const v of rightNodes) {
            edges.push({
              id: `e_${edgeOrder}`,
              from: u.id,
              to: v.id,
              label: edgeTok.label,
              labelLines: edgeTok.label ? edgeTok.label.split("\n") : undefined,
              style: edgeTok.style,
              arrowStart: edgeTok.arrowStart,
              arrowEnd: edgeTok.arrowEnd,
              order: edgeOrder++,
            });
          }
        }
        leftNodes = rightNodes;
        pos = rightGroup.next;
      }
    }
  }

  for (const assign of classAssigns) {
    for (const id of assign.ids) {
      const node = nodes.get(id);
      if (node) node.className = assign.cls;
    }
  }
  for (const node of nodes.values()) {
    const fromClass = node.className ? classDefs.get(node.className) : undefined;
    const direct = inlineStyles.get(node.id);
    if (fromClass || direct) node.style = { ...fromClass, ...direct };
  }

  if (nodes.size === 0) return null;
  return {
    kind: "flowchart",
    direction,
    nodes: [...nodes.values()],
    edges,
    subgraphs: subgraphs.filter((sg) => sg.nodeIds.length > 0),
  };
}

function parseStateDiagram(rawLines: string[]): ParsedMermaid | null {
  let direction: FlowDirection = "TD";
  const nodes = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];
  const subgraphs: MermaidSubgraph[] = [];
  const stack: MermaidSubgraph[] = [];
  let nodeOrder = 0;
  let edgeOrder = 0;
  let startCount = 0;
  let endCount = 0;

  const ensureState = (rawId: string, asTarget: boolean, label?: string): MermaidNode => {
    let id = rawId.trim();
    let shape: NodeShape = "rounded";
    let text = label;
    if (id === "[*]") {
      id = asTarget ? `__end_${endCount++}` : `__start_${startCount++}`;
      shape = asTarget ? "state-end" : "state-start";
      text = "";
    }
    const existing = nodes.get(id);
    const activeSub = stack.at(-1)?.id;
    if (existing) {
      if (text !== undefined && text.length > 0) {
        existing.label = text;
        existing.lines = text.split("\n");
      }
      if (activeSub && !existing.subgraphId) {
        existing.subgraphId = activeSub;
        stack.at(-1)!.nodeIds.push(id);
      }
      return existing;
    }
    const resolved = text !== undefined ? text : id;
    const node: MermaidNode = {
      id,
      label: resolved,
      lines: resolved ? resolved.split("\n") : [],
      shape,
      subgraphId: activeSub,
      order: nodeOrder++,
    };
    nodes.set(id, node);
    if (activeSub) stack.at(-1)!.nodeIds.push(id);
    return node;
  };

  for (const rawLine of rawLines) {
    const cleaned = stripLineComment(rawLine).trim();
    if (!cleaned) continue;
    const dir = /^direction\s+(TB|TD|BT|RL|LR)\b/i.exec(cleaned);
    if (dir) {
      direction = dir[1].toUpperCase() as FlowDirection;
      continue;
    }
    if (/^note\b/i.test(cleaned)) continue;
    if (cleaned === "}") {
      stack.pop();
      continue;
    }
    const composite = /^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$/i.exec(cleaned);
    if (composite) {
      const sg: MermaidSubgraph = {
        id: composite[2],
        title: decodeMermaidLabel(composite[1] ?? composite[2]),
        parentId: stack.at(-1)?.id,
        nodeIds: [],
      };
      subgraphs.push(sg);
      stack.push(sg);
      continue;
    }
    const stateAlias = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(cleaned);
    if (stateAlias) {
      ensureState(stateAlias[2], false, decodeMermaidLabel(stateAlias[1]));
      continue;
    }
    const trans =
      /^(\[\*\]|[\p{L}\p{N}_.-]+)\s*-->\s*(\[\*\]|[\p{L}\p{N}_.-]+)(?:\s*:\s*(.+))?$/u.exec(
        cleaned,
      );
    if (trans) {
      const from = ensureState(trans[1], false);
      const to = ensureState(trans[2], true);
      const label = trans[3] ? decodeMermaidLabel(trans[3]) : undefined;
      edges.push({
        id: `e_${edgeOrder}`,
        from: from.id,
        to: to.id,
        label: label || undefined,
        labelLines: label ? label.split("\n") : undefined,
        style: "solid",
        arrowStart: false,
        arrowEnd: true,
        order: edgeOrder++,
      });
      continue;
    }
    const desc = /^([\p{L}\p{N}_.-]+)\s*:\s*(.+)$/u.exec(cleaned);
    if (desc) {
      const existing = nodes.get(desc[1]);
      const extra = decodeMermaidLabel(desc[2]);
      if (existing) {
        const nextLabel =
          existing.label === existing.id
            ? `${existing.id}\n${extra}`
            : `${existing.label}\n${extra}`;
        existing.label = nextLabel;
        existing.lines = nextLabel.split("\n");
      } else {
        ensureState(desc[1], false, `${desc[1]}\n${extra}`);
      }
    }
  }

  if (nodes.size === 0) return null;
  return {
    kind: "state",
    direction,
    nodes: [...nodes.values()],
    edges,
    subgraphs: subgraphs.filter((sg) => sg.nodeIds.length > 0),
  };
}

// ---- Text measurement & wrapping -------------------------------------------

const WIDE_CHAR =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;

export function estimateTextWidth(text: string, fontSize: number, bold: boolean): number {
  let units = 0;
  for (const ch of text) {
    if (WIDE_CHAR.test(ch)) units += 1.02;
    else if (ch === " ") units += 0.3;
    else if ("ilI1.,:;|!/'`".includes(ch)) units += 0.34;
    else if ("mwMW@#%&".includes(ch)) units += 0.84;
    else units += 0.58;
  }
  return Math.ceil(units * fontSize * (bold ? 1.04 : 1));
}

let measureCanvas: CanvasRenderingContext2D | null | undefined;
export function browserTextMeasure(text: string, fontSize: number, bold: boolean): number {
  if (measureCanvas === undefined) {
    try {
      const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
      measureCanvas = canvas?.getContext("2d") ?? null;
    } catch {
      measureCanvas = null;
    }
  }
  if (!measureCanvas) return estimateTextWidth(text, fontSize, bold);
  measureCanvas.font = `${bold ? 600 : 400} ${fontSize}px "Segoe UI Variable", "Segoe UI", -apple-system, system-ui, "PingFang SC", "Microsoft YaHei UI", sans-serif`;
  const w = measureCanvas.measureText(text).width;
  return w > 0 ? Math.ceil(w + 2) : estimateTextWidth(text, fontSize, bold);
}

function wrapLines(lines: string[], maxWidth: number, measure: TextMeasureFn): string[] {
  const out: string[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const bold = idx === 0;
    const size = idx === 0 ? 13 : 12;
    if (measure(raw, size, bold) <= maxWidth) {
      out.push(raw);
      continue;
    }
    let current = "";
    for (const ch of raw) {
      const next = current + ch;
      if (current && measure(next, size, bold) > maxWidth) {
        const lastSpace = current.lastIndexOf(" ");
        if (lastSpace > current.length * 0.45) {
          out.push(current.slice(0, lastSpace).trimEnd());
          current = current.slice(lastSpace + 1) + ch;
        } else {
          out.push(current.trimEnd());
          current = ch === " " ? "" : ch;
        }
      } else {
        current = next;
      }
    }
    if (current.trim()) out.push(current.trim());
  }
  return out;
}

// ---- Sugiyama layered DAG layout -------------------------------------------

interface LayerItem {
  id: string;
  isDummy: boolean;
  edgeIndex?: number;
  width: number;
  height: number;
  rank: number;
  order: number;
  x: number;
  y: number;
}

const MAX_NODE_TEXT_W = 420;
const MAX_EDGE_LABEL_W = 210;
const EDGE_LABEL_FONT = 11.5;

export function layoutMermaidDiagram(
  parsed: ParsedMermaid,
  measure: TextMeasureFn = browserTextMeasure,
): DiagramLayout {
  const horizontal = parsed.direction === "LR" || parsed.direction === "RL";
  const reverseAxis = parsed.direction === "BT" || parsed.direction === "RL";
  const nodeMap = new Map(parsed.nodes.map((n) => [n.id, n]));

  // 1. Measure nodes
  const measuredNodes = new Map<string, { width: number; height: number; lines: string[] }>();
  for (const node of parsed.nodes) {
    if (node.shape === "state-start") {
      measuredNodes.set(node.id, { width: 18, height: 18, lines: [] });
      continue;
    }
    if (node.shape === "state-end") {
      measuredNodes.set(node.id, { width: 22, height: 22, lines: [] });
      continue;
    }
    const maxW = node.shape === "diamond" ? 210 : MAX_NODE_TEXT_W;
    const wrapped = wrapLines(node.lines.length ? node.lines : [node.id], maxW, measure);
    let maxLineW = 0;
    for (let i = 0; i < wrapped.length; i++) {
      const w = measure(wrapped[i], i === 0 ? 13 : 12, i === 0);
      if (w > maxLineW) maxLineW = w;
    }
    const lineH = 19;
    const textH = wrapped.length * lineH + (wrapped.length > 1 ? 3 : 0);
    let width: number;
    let height: number;
    if (node.shape === "diamond") {
      width = Math.max(128, Math.ceil(maxLineW * 1.68 + 38));
      height = Math.max(66, Math.ceil(textH * 1.95 + 26));
    } else if (node.shape === "circle" || node.shape === "double-circle") {
      const d = Math.max(58, Math.ceil(Math.hypot(maxLineW, textH) + 26));
      width = d;
      height = d;
    } else if (node.shape === "hexagon") {
      width = Math.max(120, maxLineW + 52);
      height = Math.max(46, textH + 22);
    } else if (node.shape === "subroutine" || node.shape === "parallelogram") {
      width = Math.max(124, maxLineW + 52);
      height = Math.max(46, textH + 22);
    } else if (node.shape === "cylinder") {
      width = Math.max(116, maxLineW + 40);
      height = Math.max(54, textH + 30);
    } else {
      width = Math.max(112, maxLineW + 38);
      height = Math.max(44, textH + 22);
    }
    measuredNodes.set(node.id, { width, height, lines: wrapped });
  }

  // Measure edge labels
  const edgeLabels = parsed.edges.map((edge) => {
    if (!edge.labelLines?.length) return undefined;
    const lines = wrapLines(edge.labelLines, MAX_EDGE_LABEL_W, (t, _s, _b) =>
      measure(t, EDGE_LABEL_FONT, false),
    );
    const maxW = Math.max(...lines.map((l) => measure(l, EDGE_LABEL_FONT, false)));
    return {
      lines,
      width: maxW + 18,
      height: lines.length * 16 + 8,
    };
  });

  // 2. Cycle detection via DFS in declaration order
  const adj = new Map<string, number[]>();
  for (const n of parsed.nodes) adj.set(n.id, []);
  parsed.edges.forEach((e, idx) => adj.get(e.from)?.push(idx));

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const backEdges = new Set<number>();

  const dfs = (id: string) => {
    visited.add(id);
    visiting.add(id);
    for (const edgeIdx of adj.get(id) ?? []) {
      const target = parsed.edges[edgeIdx].to;
      if (target === id || visiting.has(target)) {
        backEdges.add(edgeIdx);
      } else if (!visited.has(target)) {
        dfs(target);
      }
    }
    visiting.delete(id);
  };
  for (const n of parsed.nodes) {
    if (!visited.has(n.id)) dfs(n.id);
  }

  // 3. Longest-path rank assignment on the forward DAG
  const rank = new Map<string, number>();
  const inCount = new Map<string, number>();
  const forwardOut = new Map<string, string[]>();
  for (const n of parsed.nodes) {
    rank.set(n.id, 0);
    inCount.set(n.id, 0);
    forwardOut.set(n.id, []);
  }
  parsed.edges.forEach((e, idx) => {
    if (backEdges.has(idx)) return;
    forwardOut.get(e.from)!.push(e.to);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  });

  const queue: string[] = [];
  for (const n of parsed.nodes) {
    if (inCount.get(n.id) === 0) queue.push(n.id);
  }
  while (queue.length > 0) {
    const u = queue.shift()!;
    const ru = rank.get(u) ?? 0;
    for (const v of forwardOut.get(u) ?? []) {
      if ((rank.get(v) ?? 0) < ru + 1) rank.set(v, ru + 1);
      const rem = (inCount.get(v) ?? 1) - 1;
      inCount.set(v, rem);
      if (rem === 0) queue.push(v);
    }
  }

  // Pull isolated source nodes closer to their children so entry stubs don't stretch
  for (const n of parsed.nodes) {
    const hasIn = parsed.edges.some((e, i) => !backEdges.has(i) && e.to === n.id);
    const outs = forwardOut.get(n.id) ?? [];
    if (!hasIn && outs.length > 0) {
      const minChild = Math.min(...outs.map((v) => rank.get(v) ?? 0));
      if (minChild > 1) rank.set(n.id, minChild - 1);
    }
  }

  const maxRank = Math.max(0, ...rank.values());

  // 4. Build layer items + virtual dummy nodes for edges spanning > 1 rank
  const layers: LayerItem[][] = Array.from({ length: maxRank + 1 }, () => []);
  const itemById = new Map<string, LayerItem>();

  for (const node of parsed.nodes) {
    const r = rank.get(node.id) ?? 0;
    const m = measuredNodes.get(node.id)!;
    const item: LayerItem = {
      id: node.id,
      isDummy: false,
      width: horizontal ? m.height : m.width,
      height: horizontal ? m.width : m.height,
      rank: r,
      order: node.order,
      x: 0,
      y: 0,
    };
    layers[r].push(item);
    itemById.set(node.id, item);
  }

  const edgeChains = new Map<number, LayerItem[]>();
  const dummyLabelRank = new Map<number, number>();
  parsed.edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    const rFrom = rank.get(edge.from) ?? 0;
    const rTo = rank.get(edge.to) ?? 0;
    if (rTo - rFrom <= 1) return;
    const chain: LayerItem[] = [];
    const midRank = rFrom + Math.floor((rTo - rFrom) / 2);
    const lbl = edgeLabels[idx];
    if (lbl) dummyLabelRank.set(idx, midRank);
    for (let r = rFrom + 1; r < rTo; r++) {
      const holdsLabel = lbl && r === midRank;
      const crossSpan = holdsLabel ? (horizontal ? lbl.height + 16 : lbl.width + 20) : 28;
      const mainSpan = holdsLabel ? (horizontal ? lbl.width + 12 : lbl.height + 10) : 12;
      const dummy: LayerItem = {
        id: `__dummy_${idx}_${r}`,
        isDummy: true,
        edgeIndex: idx,
        width: crossSpan,
        height: mainSpan,
        rank: r,
        order: edge.order - 0.5,
        x: 0,
        y: 0,
      };
      layers[r].push(dummy);
      itemById.set(dummy.id, dummy);
      chain.push(dummy);
    }
    edgeChains.set(idx, chain);
  });

  // Build layer-to-layer adjacency for barycenter crossing reduction
  const downNeighbors = new Map<string, string[]>();
  const upNeighbors = new Map<string, string[]>();
  for (const layer of layers) {
    for (const item of layer) {
      downNeighbors.set(item.id, []);
      upNeighbors.set(item.id, []);
    }
  }
  parsed.edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    const chain = edgeChains.get(idx) ?? [];
    const seq = [edge.from, ...chain.map((d) => d.id), edge.to];
    for (let i = 0; i < seq.length - 1; i++) {
      downNeighbors.get(seq[i])?.push(seq[i + 1]);
      upNeighbors.get(seq[i + 1])?.push(seq[i]);
    }
  });

  // Initial sort by declaration order
  for (const layer of layers) layer.sort((a, b) => a.order - b.order);

  // 4 sweeps of barycenter ordering
  const positionOf = (layer: LayerItem[]) => new Map(layer.map((item, idx) => [item.id, idx]));

  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < layers.length; r++) {
      const prevPos = positionOf(layers[r - 1]);
      layers[r].sort((a, b) => {
        const score = (it: LayerItem) => {
          const ns = upNeighbors.get(it.id) ?? [];
          if (!ns.length) return it.order;
          return ns.reduce((s, n) => s + (prevPos.get(n) ?? 0), 0) / ns.length;
        };
        const diff = score(a) - score(b);
        return Math.abs(diff) > 1e-4 ? diff : a.order - b.order;
      });
    }
    for (let r = layers.length - 2; r >= 0; r--) {
      const nextPos = positionOf(layers[r + 1]);
      layers[r].sort((a, b) => {
        const score = (it: LayerItem) => {
          const ns = downNeighbors.get(it.id) ?? [];
          if (!ns.length) return it.order;
          return ns.reduce((s, n) => s + (nextPos.get(n) ?? 0), 0) / ns.length;
        };
        const diff = score(a) - score(b);
        return Math.abs(diff) > 1e-4 ? diff : a.order - b.order;
      });
    }
  }

  // 5. Assign coordinates in logical (main = Y, cross = X) space
  const GAP_CROSS = horizontal ? 34 : 42;
  const rankHasLabel = new Array<boolean>(layers.length).fill(false);
  parsed.edges.forEach((edge, idx) => {
    if (backEdges.has(idx) || !edgeLabels[idx]) return;
    const rFrom = rank.get(edge.from) ?? 0;
    const rTo = rank.get(edge.to) ?? 0;
    if (rTo - rFrom === 1) rankHasLabel[rFrom] = true;
  });

  const layerHeights = layers.map((layer) =>
    layer.length ? Math.max(...layer.map((it) => it.height)) : 0,
  );
  const layerWidths = layers.map((layer) =>
    layer.reduce((sum, it, i) => sum + it.width + (i > 0 ? GAP_CROSS : 0), 0),
  );
  const maxLayerW = Math.max(0, ...layerWidths);

  // Subtle subgraph vertical padding when crossing subgraph boundaries
  let cursorMain = 0;
  for (let r = 0; r < layers.length; r++) {
    const layer = layers[r];
    const rowW = layerWidths[r];
    let cursorCross = (maxLayerW - rowW) / 2;
    const centerMain = cursorMain + layerHeights[r] / 2;
    for (const item of layer) {
      item.x = cursorCross + item.width / 2;
      item.y = centerMain;
      cursorCross += item.width + GAP_CROSS;
    }
    const gapMain = rankHasLabel[r] ? (horizontal ? 78 : 66) : horizontal ? 54 : 44;
    cursorMain += layerHeights[r] + (r < layers.length - 1 ? gapMain : 0);
  }
  const totalMain = cursorMain;

  // Map logical (cross, main) to screen (x, y)
  const toScreen = (cross: number, main: number): Point => {
    const m = reverseAxis ? totalMain - main : main;
    return horizontal ? { x: m, y: cross } : { x: cross, y: m };
  };

  const layoutNodes: LayoutNode[] = [];
  const layoutNodeMap = new Map<string, LayoutNode>();
  for (const node of parsed.nodes) {
    const item = itemById.get(node.id)!;
    const m = measuredNodes.get(node.id)!;
    const center = toScreen(item.x, item.y);
    const ln: LayoutNode = {
      node,
      x: center.x,
      y: center.y,
      width: m.width,
      height: m.height,
      lines: m.lines,
      rank: item.rank,
    };
    layoutNodes.push(ln);
    layoutNodeMap.set(node.id, ln);
  }

  // Compute subgraph bounding boxes (inner before outer)
  const layoutSubgraphs: LayoutSubgraph[] = [];
  const subBoxById = new Map<string, LayoutSubgraph>();
  for (let i = parsed.subgraphs.length - 1; i >= 0; i--) {
    const sg = parsed.subgraphs[i];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const nid of sg.nodeIds) {
      const ln = layoutNodeMap.get(nid);
      if (!ln) continue;
      minX = Math.min(minX, ln.x - ln.width / 2);
      minY = Math.min(minY, ln.y - ln.height / 2);
      maxX = Math.max(maxX, ln.x + ln.width / 2);
      maxY = Math.max(maxY, ln.y + ln.height / 2);
    }
    for (const child of layoutSubgraphs) {
      if (child.subgraph.parentId !== sg.id) continue;
      minX = Math.min(minX, child.x);
      minY = Math.min(minY, child.y);
      maxX = Math.max(maxX, child.x + child.width);
      maxY = Math.max(maxY, child.y + child.height);
    }
    if (!Number.isFinite(minX)) continue;
    const padX = 18;
    const padTop = 32;
    const padBottom = 16;
    const box: LayoutSubgraph = {
      subgraph: sg,
      x: minX - padX,
      y: minY - padTop,
      width: maxX - minX + padX * 2,
      height: maxY - minY + padTop + padBottom,
    };
    layoutSubgraphs.push(box);
    subBoxById.set(sg.id, box);
  }
  layoutSubgraphs.reverse();

  // 6. Compute port distribution for multi-edge nodes
  const outByNode = new Map<string, number[]>();
  const inByNode = new Map<string, number[]>();
  parsed.edges.forEach((edge, idx) => {
    if (backEdges.has(idx)) return;
    outByNode.set(edge.from, [...(outByNode.get(edge.from) ?? []), idx]);
    inByNode.set(edge.to, [...(inByNode.get(edge.to) ?? []), idx]);
  });

  const targetCross = (edgeIdx: number, end: "from" | "to"): number => {
    const edge = parsed.edges[edgeIdx];
    const chain = edgeChains.get(edgeIdx);
    const refId = end === "from" ? (chain?.[0]?.id ?? edge.to) : (chain?.at(-1)?.id ?? edge.from);
    const ref = itemById.get(refId);
    return ref ? ref.x : 0;
  };

  for (const list of outByNode.values()) {
    list.sort((a, b) => targetCross(a, "from") - targetCross(b, "from"));
  }
  for (const list of inByNode.values()) {
    list.sort((a, b) => targetCross(a, "to") - targetCross(b, "to"));
  }

  const exitPort = (ln: LayoutNode, edgeIdx: number): { pt: Point; sideExit: -1 | 0 | 1 } => {
    const list = outByNode.get(ln.node.id) ?? [edgeIdx];
    const slot = Math.max(0, list.indexOf(edgeIdx));
    const count = list.length;
    const tCross = targetCross(edgeIdx, "from");
    const selfItem = itemById.get(ln.node.id)!;
    const dxCross = tCross - selfItem.x;

    // Diamonds look cleanest exiting left/right vertices on forked branches
    if (ln.node.shape === "diamond" && count >= 2) {
      if (!horizontal) {
        if (dxCross < -20) return { pt: { x: ln.x - ln.width / 2, y: ln.y }, sideExit: -1 };
        if (dxCross > 20) return { pt: { x: ln.x + ln.width / 2, y: ln.y }, sideExit: 1 };
      } else {
        if (dxCross < -20) return { pt: { x: ln.x, y: ln.y - ln.height / 2 }, sideExit: -1 };
        if (dxCross > 20) return { pt: { x: ln.x, y: ln.y + ln.height / 2 }, sideExit: 1 };
      }
    }

    const offset =
      count === 1
        ? 0
        : (slot / (count - 1) - 0.5) * Math.min(horizontal ? ln.height : ln.width, 160) * 0.52;
    if (!horizontal) {
      const y = reverseAxis ? ln.y - ln.height / 2 : ln.y + ln.height / 2;
      return { pt: { x: ln.x + offset, y }, sideExit: 0 };
    }
    const x = reverseAxis ? ln.x - ln.width / 2 : ln.x + ln.width / 2;
    return { pt: { x, y: ln.y + offset }, sideExit: 0 };
  };

  const entryPort = (ln: LayoutNode, edgeIdx: number): Point => {
    const list = inByNode.get(ln.node.id) ?? [edgeIdx];
    const slot = Math.max(0, list.indexOf(edgeIdx));
    const count = list.length;
    const offset =
      count === 1
        ? 0
        : (slot / (count - 1) - 0.5) * Math.min(horizontal ? ln.height : ln.width, 160) * 0.52;
    if (!horizontal) {
      const y = reverseAxis ? ln.y + ln.height / 2 : ln.y - ln.height / 2;
      return { x: ln.x + offset, y };
    }
    const x = reverseAxis ? ln.x + ln.width / 2 : ln.x - ln.width / 2;
    return { x, y: ln.y + offset };
  };

  // Compute outer margin for back-edges (cycles)
  let boundsMaxX = Math.max(
    ...layoutNodes.map((n) => n.x + n.width / 2),
    ...layoutSubgraphs.map((s) => s.x + s.width),
  );
  let boundsMaxY = Math.max(
    ...layoutNodes.map((n) => n.y + n.height / 2),
    ...layoutSubgraphs.map((s) => s.y + s.height),
  );
  let backLane = 0;

  // 7. Route all edges and place label pills
  const layoutEdges: LayoutEdge[] = [];
  parsed.edges.forEach((edge, idx) => {
    const fromNode = layoutNodeMap.get(edge.from);
    const toNode = layoutNodeMap.get(edge.to);
    if (!fromNode || !toNode) return;
    const lbl = edgeLabels[idx];

    if (backEdges.has(idx)) {
      const laneOffset = 34 + backLane++ * 30;
      let points: Point[];
      let labelPos: Point | undefined;
      if (!horizontal) {
        const laneX = boundsMaxX + laneOffset;
        const p0 = { x: fromNode.x + fromNode.width / 2, y: fromNode.y };
        const p3 = { x: toNode.x + toNode.width / 2, y: toNode.y };
        const p1 = { x: laneX, y: p0.y };
        const p2 = { x: laneX, y: p3.y };
        points = [p0, p1, p2, p3];
        if (lbl) labelPos = { x: laneX, y: (p0.y + p3.y) / 2 };
        boundsMaxX = Math.max(boundsMaxX, laneX + (lbl ? lbl.width / 2 + 8 : 10));
      } else {
        const laneY = boundsMaxY + laneOffset;
        const p0 = { x: fromNode.x, y: fromNode.y + fromNode.height / 2 };
        const p3 = { x: toNode.x, y: toNode.y + toNode.height / 2 };
        const p1 = { x: p0.x, y: laneY };
        const p2 = { x: p3.x, y: laneY };
        points = [p0, p1, p2, p3];
        if (lbl) labelPos = { x: (p0.x + p3.x) / 2, y: laneY };
        boundsMaxY = Math.max(boundsMaxY, laneY + (lbl ? lbl.height / 2 + 8 : 10));
      }
      layoutEdges.push({
        edge,
        points,
        path: buildSmoothPath(points, horizontal, true),
        labelPos,
        labelSize: lbl ? { width: lbl.width, height: lbl.height } : undefined,
        labelLines: lbl?.lines,
        isBackEdge: true,
      });
      return;
    }

    const { pt: startPt, sideExit } = exitPort(fromNode, idx);
    const endPt = entryPort(toNode, idx);
    const chain = edgeChains.get(idx) ?? [];
    const midPoints = chain.map((d) => toScreen(d.x, d.y));
    const points = [startPt, ...midPoints, endPt];

    const path = buildSmoothPath(points, horizontal, false, sideExit);
    let labelPos: Point | undefined;
    if (lbl) {
      const labelRank = dummyLabelRank.get(idx);
      if (labelRank !== undefined && chain.length > 0) {
        const holder = chain.find((d) => d.rank === labelRank) ?? chain[0];
        labelPos = toScreen(holder.x, holder.y);
      } else if (sideExit !== 0) {
        // Place pill cleanly in the unobstructed gap between source bottom & target top
        if (!horizontal) {
          const fromEdge = reverseAxis
            ? fromNode.y - fromNode.height / 2
            : fromNode.y + fromNode.height / 2;
          labelPos = { x: endPt.x, y: (fromEdge + endPt.y) / 2 };
        } else {
          const fromEdge = reverseAxis
            ? fromNode.x - fromNode.width / 2
            : fromNode.x + fromNode.width / 2;
          labelPos = { x: (fromEdge + endPt.x) / 2, y: endPt.y };
        }
      } else {
        labelPos = cubicMidpoint(startPt, endPt, horizontal, sideExit);
      }
    }

    layoutEdges.push({
      edge,
      points,
      path,
      labelPos,
      labelSize: lbl ? { width: lbl.width, height: lbl.height } : undefined,
      labelLines: lbl?.lines,
      isBackEdge: false,
    });
  });

  // 8. Normalize viewport bounding box with clean outer padding
  const edgeSideExit: Array<-1 | 0 | 1> = layoutEdges.map((e) => {
    if (e.isBackEdge) return 0;
    const fromNode = layoutNodeMap.get(e.edge.from);
    return fromNode ? exitPort(fromNode, parsed.edges.indexOf(e.edge)).sideExit : 0;
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const includeRect = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const n of layoutNodes)
    includeRect(n.x - n.width / 2, n.y - n.height / 2, n.width, n.height);
  for (const s of layoutSubgraphs) includeRect(s.x, s.y, s.width, s.height);
  for (const e of layoutEdges) {
    for (const p of e.points) includeRect(p.x - 4, p.y - 4, 8, 8);
    if (e.labelPos && e.labelSize) {
      includeRect(
        e.labelPos.x - e.labelSize.width / 2,
        e.labelPos.y - e.labelSize.height / 2,
        e.labelSize.width,
        e.labelSize.height,
      );
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 200;
    maxY = 100;
  }

  const PAD = 24;
  const shiftX = PAD - minX;
  const shiftY = PAD - minY;
  for (const n of layoutNodes) {
    n.x += shiftX;
    n.y += shiftY;
  }
  for (const s of layoutSubgraphs) {
    s.x += shiftX;
    s.y += shiftY;
  }
  layoutEdges.forEach((e, idx) => {
    e.points = e.points.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }));
    e.path = buildSmoothPath(e.points, horizontal, e.isBackEdge, edgeSideExit[idx]);
    if (e.labelPos) {
      e.labelPos = { x: e.labelPos.x + shiftX, y: e.labelPos.y + shiftY };
    }
  });

  // Keep `nodeMap` referenced for clarity
  void nodeMap;

  return {
    kind: parsed.kind,
    direction: parsed.direction,
    width: Math.ceil(maxX - minX + PAD * 2),
    height: Math.ceil(maxY - minY + PAD * 2),
    nodes: layoutNodes,
    edges: layoutEdges,
    subgraphs: layoutSubgraphs,
  };
}

function fmt(n: number): string {
  return Number(n.toFixed(1)).toString();
}

function cubicMidpoint(a: Point, b: Point, horizontal: boolean, sideExit: -1 | 0 | 1 = 0): Point {
  if (!horizontal) {
    const dy = (b.y - a.y) * 0.5;
    const c1 = sideExit !== 0 ? { x: b.x, y: a.y } : { x: a.x, y: a.y + dy };
    const c2 = { x: b.x, y: b.y - dy };
    return {
      x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x,
      y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y,
    };
  }
  const dx = (b.x - a.x) * 0.5;
  const c1 = sideExit !== 0 ? { x: a.x, y: b.y } : { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  return {
    x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x,
    y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y,
  };
}

function buildSmoothPath(
  points: Point[],
  horizontal: boolean,
  isBackEdge: boolean,
  sideExit: -1 | 0 | 1 = 0,
): string {
  if (points.length < 2) return "";
  if (isBackEdge && points.length === 4) {
    return roundedPolyline(points, 16);
  }
  if (points.length === 2) {
    const [a, b] = points;
    if (sideExit === 0 && (Math.abs(a.x - b.x) < 1 || Math.abs(a.y - b.y) < 1)) {
      return `M ${fmt(a.x)} ${fmt(a.y)} L ${fmt(b.x)} ${fmt(b.y)}`;
    }
    if (!horizontal) {
      const dy = (b.y - a.y) * 0.5;
      const c1x = sideExit !== 0 ? (Math.abs(b.x - a.x) >= 24 ? b.x : a.x + sideExit * 26) : a.x;
      const c1y = sideExit !== 0 ? a.y : a.y + dy;
      return `M ${fmt(a.x)} ${fmt(a.y)} C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(b.x)} ${fmt(b.y - dy)}, ${fmt(b.x)} ${fmt(b.y)}`;
    }
    const dx = (b.x - a.x) * 0.5;
    const c1x = sideExit !== 0 ? a.x : a.x + dx;
    const c1y = sideExit !== 0 ? (Math.abs(b.y - a.y) >= 24 ? b.y : a.y + sideExit * 26) : a.y;
    return `M ${fmt(a.x)} ${fmt(a.y)} C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(b.x - dx)} ${fmt(b.y)}, ${fmt(b.x)} ${fmt(b.y)}`;
  }

  // Multi-segment smooth cubic through dummy waypoints so branches glide cleanly
  let d = `M ${fmt(points[0].x)} ${fmt(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!horizontal) {
      const dy = (b.y - a.y) * 0.55;
      const c1x = i === 0 && Math.abs(b.x - a.x) > 24 ? b.x : a.x;
      const c1y = i === 0 && Math.abs(b.x - a.x) > 24 ? a.y : a.y + dy;
      d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(b.x)} ${fmt(b.y - dy)}, ${fmt(b.x)} ${fmt(b.y)}`;
    } else {
      const dx = (b.x - a.x) * 0.55;
      const c1x = i === 0 && Math.abs(b.y - a.y) > 24 ? a.x : a.x + dx;
      const c1y = i === 0 && Math.abs(b.y - a.y) > 24 ? b.y : a.y;
      d += ` C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(b.x - dx)} ${fmt(b.y)}, ${fmt(b.x)} ${fmt(b.y)}`;
    }
  }
  return d;
}

function roundedPolyline(points: Point[], radius: number): string {
  let d = `M ${fmt(points[0].x)} ${fmt(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 1) {
      d += ` L ${fmt(curr.x)} ${fmt(curr.y)}`;
      continue;
    }
    const p1x = curr.x + (v1x / len1) * r;
    const p1y = curr.y + (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;
    d += ` L ${fmt(p1x)} ${fmt(p1y)} Q ${fmt(curr.x)} ${fmt(curr.y)}, ${fmt(p2x)} ${fmt(p2y)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${fmt(last.x)} ${fmt(last.y)}`;
  return d;
}
