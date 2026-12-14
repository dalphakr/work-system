import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileChip } from "./file-links";
import { safeUrl } from "./syntax";

// JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/), the format of Obsidian's
// .canvas files.

type Side = "top" | "right" | "bottom" | "left";
type CanvasNode = {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
};
type CanvasEdge = {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: "none" | "arrow";
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
};
export interface JsonCanvas {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

const nodeTypes = new Set(["text", "file", "link", "group"]);
const sides = new Set(["top", "right", "bottom", "left"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function readNode(value: unknown): CanvasNode {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !nodeTypes.has(String(value.type)) ||
    ![value.x, value.y, value.width, value.height].every(Number.isFinite)
  )
    throw new Error(
      "A canvas node needs an id, a type, a position and a size.",
    );
  return {
    id: value.id,
    type: value.type as CanvasNode["type"],
    x: Number(value.x),
    y: Number(value.y),
    width: Number(value.width),
    height: Number(value.height),
    color: optionalString(value.color),
    text: optionalString(value.text),
    file: optionalString(value.file),
    subpath: optionalString(value.subpath),
    url: optionalString(value.url),
    label: optionalString(value.label),
  };
}

function readEdge(value: unknown, ids: Set<string>): CanvasEdge {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.fromNode !== "string" ||
    typeof value.toNode !== "string" ||
    !ids.has(value.fromNode) ||
    !ids.has(value.toNode)
  )
    throw new Error("A canvas edge needs an id and two existing nodes.");
  const side = (item: unknown) =>
    sides.has(String(item)) ? (item as Side) : undefined;
  return {
    id: value.id,
    fromNode: value.fromNode,
    toNode: value.toNode,
    fromSide: side(value.fromSide),
    toSide: side(value.toSide),
    fromEnd: value.fromEnd === "arrow" ? "arrow" : "none",
    toEnd: value.toEnd === "none" ? "none" : "arrow",
    color: optionalString(value.color),
    label: optionalString(value.label),
  };
}

export function readJsonCanvas(source: string): JsonCanvas {
  let value: unknown;
  try {
    value = JSON.parse(source || "{}");
  } catch {
    throw new Error("This canvas isn't valid JSON.");
  }
  if (!isRecord(value)) throw new Error("This canvas isn't a JSON Canvas.");
  const nodes = (Array.isArray(value.nodes) ? value.nodes : []).map(readNode);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = (Array.isArray(value.edges) ? value.edges : []).map((edge) =>
    readEdge(edge, ids),
  );
  return { nodes, edges };
}

const presetColors: Record<string, string> = {
  "1": "var(--destructive)",
  "2": "var(--badge-orange-foreground)",
  "3": "var(--badge-amber-foreground)",
  "4": "var(--badge-green-foreground)",
  "5": "var(--badge-teal-foreground)",
  "6": "var(--badge-purple-foreground)",
};

function canvasColor(color: string | undefined) {
  if (!color) return;
  if (presetColors[color]) return presetColors[color];
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
}

function anchor(node: CanvasNode, side: Side) {
  switch (side) {
    case "top":
      return { x: node.x + node.width / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left":
      return { x: node.x, y: node.y + node.height / 2 };
    case "right":
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

function facing(from: CanvasNode, to: CanvasNode): Side {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "bottom" : "top";
}

const sideDirection: Record<Side, { x: number; y: number }> = {
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

function edgePath(edge: CanvasEdge, nodes: Map<string, CanvasNode>) {
  const from = nodes.get(edge.fromNode);
  const to = nodes.get(edge.toNode);
  if (!from || !to) return;
  const fromSide = edge.fromSide ?? facing(from, to);
  const toSide = edge.toSide ?? facing(to, from);
  const start = anchor(from, fromSide);
  const end = anchor(to, toSide);
  const bend = Math.max(40, Math.hypot(end.x - start.x, end.y - start.y) / 3);
  const c1 = {
    x: start.x + sideDirection[fromSide].x * bend,
    y: start.y + sideDirection[fromSide].y * bend,
  };
  const c2 = {
    x: end.x + sideDirection[toSide].x * bend,
    y: end.y + sideDirection[toSide].y * bend,
  };
  return {
    d: `M ${start.x} ${start.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`,
    middle: {
      x: (start.x + 3 * c1.x + 3 * c2.x + end.x) / 8,
      y: (start.y + 3 * c1.y + 3 * c2.y + end.y) / 8,
    },
  };
}

const padding = 40;

function NodeContent({
  node,
  renderText,
}: {
  node: CanvasNode;
  renderText: (text: string) => ReactNode;
}) {
  switch (node.type) {
    case "text":
      return renderText(node.text ?? "");
    case "file":
      return node.file ? (
        <FileChip
          file={{
            path: node.file,
            ...(node.subpath?.startsWith("#^")
              ? { block: node.subpath.slice(2) }
              : node.subpath?.startsWith("#")
                ? { heading: node.subpath.slice(1) }
                : {}),
          }}
        />
      ) : null;
    case "link": {
      const href = node.url && safeUrl(node.url);
      return href ? (
        <a href={href} target="_blank" rel="noreferrer">
          {node.url}
        </a>
      ) : (
        node.url
      );
    }
    case "group":
      return null;
  }
}

/** A read-only JSON Canvas preview, fitted to the width of its block. */
export function CanvasView({
  canvas,
  renderText,
  label,
}: {
  canvas: JsonCanvas;
  renderText: (text: string) => ReactNode;
  label: string;
}) {
  const frame = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    return () => resize.disconnect();
  }, []);

  const layout = useMemo(() => {
    const { nodes } = canvas;
    const minX = Math.min(0, ...nodes.map((node) => node.x)) - padding;
    const minY = Math.min(0, ...nodes.map((node) => node.y)) - padding;
    const maxX =
      Math.max(0, ...nodes.map((node) => node.x + node.width)) + padding;
    const maxY =
      Math.max(0, ...nodes.map((node) => node.y + node.height)) + padding;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return {
      minX,
      minY,
      width: maxX - minX,
      height: maxY - minY,
      byId,
      // Groups sit behind the nodes they contain.
      ordered: [
        ...nodes.filter((node) => node.type === "group"),
        ...nodes.filter((node) => node.type !== "group"),
      ],
    };
  }, [canvas]);
  const scale = width ? Math.min(1, width / layout.width) : 1;

  return (
    <figure
      ref={frame}
      className="work-markdown-canvas"
      aria-label={label}
      style={{ height: layout.height * scale }}
    >
      <div
        className="work-markdown-canvas-plane"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `scale(${scale})`,
        }}
      >
        {layout.ordered.map((node) => (
          <div
            key={node.id}
            className="work-markdown-canvas-node"
            data-type={node.type}
            style={
              {
                left: node.x - layout.minX,
                top: node.y - layout.minY,
                width: node.width,
                height: node.height,
                "--canvas-color": canvasColor(node.color),
              } as CSSProperties
            }
          >
            {node.type === "group" && node.label && (
              <span className="work-markdown-canvas-group-label">
                {node.label}
              </span>
            )}
            <NodeContent node={node} renderText={renderText} />
          </div>
        ))}
        <svg
          className="work-markdown-canvas-edges"
          width={layout.width}
          height={layout.height}
          viewBox={`${layout.minX} ${layout.minY} ${layout.width} ${layout.height}`}
          aria-hidden="true"
        >
          {canvas.edges.map((edge) => {
            const path = edgePath(edge, layout.byId);
            if (!path) return null;
            const color = canvasColor(edge.color);
            return (
              <g key={edge.id} style={color ? { color } : undefined}>
                <path
                  d={path.d}
                  markerStart={
                    edge.fromEnd === "arrow"
                      ? "url(#work-canvas-arrow-start)"
                      : undefined
                  }
                  markerEnd={
                    edge.toEnd === "arrow"
                      ? "url(#work-canvas-arrow)"
                      : undefined
                  }
                />
                {edge.label && (
                  <text x={path.middle.x} y={path.middle.y} textAnchor="middle">
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
          <defs>
            <marker
              id="work-canvas-arrow"
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" />
            </marker>
            <marker
              id="work-canvas-arrow-start"
              viewBox="0 0 10 10"
              refX="0"
              refY="5"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M 10 0 L 0 5 L 10 10 z" />
            </marker>
          </defs>
        </svg>
      </div>
    </figure>
  );
}
