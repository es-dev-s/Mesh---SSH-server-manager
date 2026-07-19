import { useEffect, useRef } from "react";
import { Terminal } from "lucide-react";

export function LogTerminal({
  lines,
  title = "Output",
  subtitle,
  active = false,
  maxHeight = 320,
}: {
  lines: string[];
  title?: string;
  subtitle?: string;
  active?: boolean;
  maxHeight?: number;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active && endRef.current) {
      endRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [lines, active]);

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#0a0a0b]/90 ring-1 ring-white/[0.04]">
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.05] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
          <div className="min-w-0">
            <p className="truncate text-[12px] font-semibold text-neutral-200">{title}</p>
            {subtitle ? (
              <p className="truncate text-[10px] text-neutral-600">{subtitle}</p>
            ) : null}
          </div>
        </div>
        {active ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            Live
          </span>
        ) : null}
      </div>
      <div
        ref={containerRef}
        className="overflow-auto px-4 py-3 font-mono text-[11px] leading-relaxed text-neutral-300"
        style={{ maxHeight }}
      >
        {lines.length === 0 ? (
          <p className="text-neutral-600">Waiting for output…</p>
        ) : (
          lines.map((line, index) => (
            <div key={`${index}-${line.slice(0, 24)}`} className="whitespace-pre-wrap break-all">
              {line}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
