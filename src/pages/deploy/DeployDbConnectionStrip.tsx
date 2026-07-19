import { Database, Rocket } from "lucide-react";
import { useId, useMemo } from "react";
import type { DbEnvBinding } from "../../lib/envPlaceholders";
import type { WorkspaceDbDirectUrls } from "../../types/database";

type ConnectionStatus = "live" | "pending" | "missing";

const NODE_W = 172;
const NODE_H = 68;
const APP_X = 20;
const DB_X = 248;
const ROW_GAP = 88;

function resolveStatus(
  dbAvailable: boolean,
  pendingRedeploy: boolean,
  runtimeOnline: boolean,
): ConnectionStatus {
  if (!dbAvailable) return "missing";
  if (pendingRedeploy || !runtimeOnline) return "pending";
  return "live";
}

function statusTheme(status: ConnectionStatus) {
  switch (status) {
    case "live":
      return {
        stroke: "#34d399",
        glow: "rgba(52,211,153,0.45)",
        label: "Connected",
        nodeRing: "ring-emerald-400/35",
        nodeBorder: "border-emerald-400/30",
        dot: "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.65)]",
      };
    case "pending":
      return {
        stroke: "#fbbf24",
        glow: "rgba(251,191,36,0.35)",
        label: "Pending redeploy",
        nodeRing: "ring-amber-400/30",
        nodeBorder: "border-amber-400/25",
        dot: "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.55)]",
      };
    case "missing":
      return {
        stroke: "#f87171",
        glow: "rgba(248,113,113,0.3)",
        label: "Database missing",
        nodeRing: "ring-red-400/25",
        nodeBorder: "border-red-400/20",
        dot: "bg-red-400",
      };
  }
}

function bezierPath(x1: number, y1: number, x2: number, y2: number) {
  const bend = Math.max(48, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

function midpointOnBezier(x1: number, y1: number, x2: number, y2: number) {
  const bend = Math.max(48, Math.abs(x2 - x1) * 0.45);
  const t = 0.5;
  const cx1 = x1 + bend;
  const cy1 = y1;
  const cx2 = x2 - bend;
  const cy2 = y2;
  const mt = 1 - t;
  const x =
    mt * mt * mt * x1 +
    3 * mt * mt * t * cx1 +
    3 * mt * t * t * cx2 +
    t * t * t * x2;
  const y =
    mt * mt * mt * y1 +
    3 * mt * mt * t * cy1 +
    3 * mt * t * t * cy2 +
    t * t * t * y2;
  return { x, y };
}

function MiniAppNode({
  name,
  top,
  highlighted,
}: {
  name: string;
  top: number;
  highlighted: boolean;
}) {
  return (
    <div
      className={[
        "absolute z-10 rounded-2xl border bg-[#141c24]/95 px-3.5 py-3 shadow-lg backdrop-blur-sm",
        highlighted
          ? "border-sky-400/40 shadow-[0_0_28px_rgba(56,189,248,0.14)] ring-1 ring-sky-400/25"
          : "border-white/[0.08]",
      ].join(" ")}
      style={{ left: APP_X, top, width: NODE_W, height: NODE_H }}
    >
      <div className="flex h-full items-center gap-2.5">
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300 ring-1 ring-white/[0.06]">
          <Rocket className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] font-semibold text-white">{name}</p>
          <p className="text-[10px] text-neutral-500">Deployment</p>
        </div>
        <span className="connection-port connection-port-out h-2 w-2 shrink-0 rounded-full bg-sky-400/80 ring-2 ring-[#0c1018]" />
      </div>
    </div>
  );
}

function MiniDbNode({
  name,
  engine,
  status,
  top,
}: {
  name: string;
  engine: "postgresql" | "redis";
  status: ConnectionStatus;
  top: number;
}) {
  const isPg = engine === "postgresql";
  const theme = statusTheme(status);
  return (
    <div
      className={[
        "absolute z-10 rounded-2xl border bg-[#1c1c1e]/95 px-3.5 py-3 shadow-lg backdrop-blur-sm ring-1",
        theme.nodeBorder,
        theme.nodeRing,
      ].join(" ")}
      style={{ left: DB_X, top, width: NODE_W, height: NODE_H }}
    >
      <div className="flex h-full items-center gap-2.5">
        <span className="connection-port connection-port-in h-2 w-2 shrink-0 rounded-full bg-violet-400/80 ring-2 ring-[#0c1018]" />
        <span
          className={[
            "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-white/[0.06]",
            isPg ? "bg-[#336791]/25 text-[#6cb2eb]" : "bg-[#dc382d]/15 text-[#f87171]",
          ].join(" ")}
        >
          <Database className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] font-semibold text-white">{name}</p>
          <p className="text-[10px] text-neutral-500">{isPg ? "PostgreSQL" : "Redis"}</p>
        </div>
        <span className={["h-1.5 w-1.5 shrink-0 rounded-full", theme.dot].join(" ")} />
      </div>
    </div>
  );
}

function ConnectionCanvas({
  appName,
  items,
}: {
  appName: string;
  items: Array<{
    binding: DbEnvBinding;
    dbName: string;
    status: ConnectionStatus;
    dbTop: number;
  }>;
}) {
  const uid = useId().replace(/:/g, "");
  const canvasHeight = useMemo(() => {
    if (items.length <= 1) return 132;
    const last = items[items.length - 1];
    return last.dbTop + NODE_H + 24;
  }, [items]);

  const appTop = canvasHeight / 2 - NODE_H / 2;
  const appAnchorY = appTop + NODE_H / 2;
  const appAnchorX = APP_X + NODE_W;

  const anyLive = items.some((item) => item.status === "live");

  return (
    <div
      className="relative overflow-hidden rounded-xl border border-white/[0.05] bg-[#0a0a0c]"
      style={{ height: canvasHeight }}
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.35]"
        style={{
          backgroundImage:
            "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.08) 1px, transparent 0)",
          backgroundSize: "18px 18px",
        }}
      />

      <svg
        className="pointer-events-none absolute inset-0 z-0 h-full w-full"
        aria-hidden
      >
        <defs>
          {items.map((_item, index) => (
              <filter key={`glow-${index}`} id={`${uid}-glow-${index}`}>
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
          ))}
        </defs>

        {items.map((item, index) => {
          const dbAnchorX = DB_X;
          const dbAnchorY = item.dbTop + NODE_H / 2;
          const path = bezierPath(appAnchorX, appAnchorY, dbAnchorX, dbAnchorY);
          const mid = midpointOnBezier(appAnchorX, appAnchorY, dbAnchorX, dbAnchorY);
          const theme = statusTheme(item.status);
          const dashed = item.status !== "live";

          return (
            <g key={`${item.binding.engine}-${item.binding.envKey}`}>
              <path
                d={path}
                fill="none"
                stroke={theme.glow}
                strokeWidth={6}
                strokeLinecap="round"
                opacity={0.35}
              />
              <path
                d={path}
                fill="none"
                stroke={theme.stroke}
                strokeWidth={2}
                strokeLinecap="round"
                strokeDasharray={dashed ? "7 5" : undefined}
                filter={`url(#${uid}-glow-${index})`}
                className={dashed ? "connection-edge-pending" : undefined}
              />
              <g transform={`translate(${mid.x - 52}, ${mid.y - 18})`}>
                <rect
                  x={0}
                  y={0}
                  width={104}
                  height={36}
                  rx={8}
                  fill="#0f1115"
                  stroke="rgba(255,255,255,0.08)"
                />
                <text
                  x={52}
                  y={13}
                  textAnchor="middle"
                  fill="#a3a3a3"
                  fontSize={9}
                  fontFamily="ui-monospace, monospace"
                >
                  {item.binding.envKey}
                </text>
                <text
                  x={52}
                  y={27}
                  textAnchor="middle"
                  fill={theme.stroke}
                  fontSize={8}
                  fontFamily="ui-monospace, monospace"
                >
                  {theme.label}
                </text>
              </g>
            </g>
          );
        })}
      </svg>

      <MiniAppNode name={appName} top={appTop} highlighted={anyLive} />

      {items.map((item) => (
        <MiniDbNode
          key={`${item.binding.engine}-${item.binding.envKey}`}
          name={item.dbName}
          engine={item.binding.engine}
          status={item.status}
          top={item.dbTop}
        />
      ))}
    </div>
  );
}

export function DeployDbConnectionStrip({
  appName,
  bindings,
  urls,
  pendingRedeploy,
  runtimeOnline,
}: {
  appName: string;
  bindings: DbEnvBinding[];
  urls: WorkspaceDbDirectUrls | null;
  pendingRedeploy: boolean;
  runtimeOnline: boolean;
}) {
  if (bindings.length === 0) return null;

  const items = bindings.map((binding, index) => {
    const isPg = binding.engine === "postgresql";
    const dbAvailable = isPg ? Boolean(urls?.postgresqlUrl) : Boolean(urls?.redisUrl);
    const dbName =
      (isPg ? urls?.postgresqlName : urls?.redisName) ??
      (isPg ? "PostgreSQL" : "Redis");
    const status = resolveStatus(dbAvailable, pendingRedeploy, runtimeOnline);
    const dbTop =
      bindings.length === 1
        ? 32
        : 16 + index * ROW_GAP;

    return { binding, dbName, status, dbTop };
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-400">
          Canvas connections
        </p>
        <p className="font-mono text-[10px] text-violet-300/80">
          {bindings.map((b) => b.placeholder).join(" · ")}
        </p>
      </div>

      <ConnectionCanvas appName={appName} items={items} />

      <p className="text-[10px] leading-relaxed text-neutral-500">
        Lines mirror how this app binds to project databases on the canvas. Redeploy to activate
        live connections.
      </p>

      <style>{`
        @keyframes connection-edge-flow {
          to { stroke-dashoffset: -24; }
        }
        .connection-edge-pending {
          animation: connection-edge-flow 1.4s linear infinite;
        }
      `}</style>
    </div>
  );
}
