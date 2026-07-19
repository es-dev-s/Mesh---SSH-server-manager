import { useId } from "react";
import type { CanvasConnectionEdge } from "./useCanvasEnvBindings";

export const CANVAS_NODE_W = 210;
export const CANVAS_NODE_H = 64;

function bezierPath(x1: number, y1: number, x2: number, y2: number) {
  const bend = Math.max(56, Math.abs(x2 - x1) * 0.42);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

function edgeTheme(status: CanvasConnectionEdge["status"]) {
  switch (status) {
    case "live":
      return { stroke: "#34d399", glow: "rgba(52,211,153,0.35)", dashed: false };
    case "draft":
      return { stroke: "#94a3b8", glow: "rgba(148,163,184,0.25)", dashed: true };
    case "pending":
      return { stroke: "#fbbf24", glow: "rgba(251,191,36,0.3)", dashed: true };
  }
}

export function CanvasConnectionLayer({
  edges,
  positions,
}: {
  edges: CanvasConnectionEdge[];
  positions: Record<string, { x: number; y: number }>;
}) {
  const uid = useId().replace(/:/g, "");
  if (edges.length === 0) return null;

  return (
    <svg
      className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible"
      aria-hidden
    >
      <defs>
        {edges.map((edge, index) => (
          <filter key={`${edge.id}-glow`} id={`${uid}-glow-${index}`}>
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        ))}
      </defs>

      {edges.map((edge, index) => {
        const from = positions[edge.deployNodeId];
        const to = positions[edge.dbNodeId];
        if (!from || !to) return null;

        const x1 = from.x + CANVAS_NODE_W;
        const y1 = from.y + CANVAS_NODE_H / 2;
        const x2 = to.x;
        const y2 = to.y + CANVAS_NODE_H / 2;
        const path = bezierPath(x1, y1, x2, y2);
        const theme = edgeTheme(edge.status);
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2 - 8;

        return (
          <g key={edge.id}>
            <path
              d={path}
              fill="none"
              stroke={theme.glow}
              strokeWidth={7}
              strokeLinecap="round"
              opacity={0.45}
            />
            <path
              d={path}
              fill="none"
              stroke={theme.stroke}
              strokeWidth={2}
              strokeLinecap="round"
              strokeDasharray={theme.dashed ? "7 5" : undefined}
              filter={`url(#${uid}-glow-${index})`}
              className={theme.dashed ? "canvas-edge-pending" : undefined}
            />
            <g transform={`translate(${midX - 46}, ${midY - 10})`}>
              <rect
                x={0}
                y={0}
                width={92}
                height={20}
                rx={6}
                fill="#0f1115"
                stroke="rgba(255,255,255,0.08)"
              />
              <text
                x={46}
                y={13}
                textAnchor="middle"
                fill="#d4d4d4"
                fontSize={9}
                fontFamily="ui-monospace, monospace"
              >
                {edge.envKey}
              </text>
            </g>
          </g>
        );
      })}

      <style>{`
        @keyframes canvas-edge-flow {
          to { stroke-dashoffset: -24; }
        }
        .canvas-edge-pending {
          animation: canvas-edge-flow 1.4s linear infinite;
        }
      `}</style>
    </svg>
  );
}
