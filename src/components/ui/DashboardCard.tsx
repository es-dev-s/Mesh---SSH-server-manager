import type { ReactNode } from "react";

export function DashboardCard({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={[
        "flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.06]",
        "bg-[#1c1c1e]/70 shadow-[0_8px_32px_rgba(0,0,0,0.18)] backdrop-blur-xl",
        className,
      ].join(" ")}
    >
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.05] px-5 py-4">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold tracking-tight text-[#f8f9fa]">{title}</h3>
          {subtitle ? (
            <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">{subtitle}</p>
          ) : null}
        </div>
        {action}
      </header>
      <div className="min-h-0 flex-1 p-5">{children}</div>
    </section>
  );
}

export function MetricTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">{label}</p>
      <p className="mt-1 text-[15px] font-semibold tracking-tight text-[#f8f9fa]">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-neutral-500">{hint}</p> : null}
    </div>
  );
}
