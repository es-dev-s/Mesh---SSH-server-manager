import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export function PageModule({
  title,
  subtitle,
  icon: Icon,
  action,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={[
        "overflow-hidden rounded-2xl border border-white/[0.06]",
        "bg-[#1c1c1e]/80 shadow-[0_8px_32px_rgba(0,0,0,0.16)] backdrop-blur-xl",
        className,
      ].join(" ")}
    >
      <header className="flex items-start justify-between gap-3 border-b border-white/[0.05] px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          {Icon ? (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] ring-1 ring-white/[0.06]">
              <Icon className="h-[18px] w-[18px] text-neutral-300" strokeWidth={1.75} />
            </div>
          ) : null}
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold tracking-tight text-[#f8f9fa]">{title}</h3>
            {subtitle ? (
              <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">{subtitle}</p>
            ) : null}
          </div>
        </div>
        {action}
      </header>
      {children ? <div className="px-5 py-4">{children}</div> : null}
    </section>
  );
}

export function ModuleRowButton({
  title,
  subtitle,
  icon: Icon,
  badge,
  onClick,
  disabled = false,
  trailing,
}: {
  title: string;
  subtitle?: string;
  icon: LucideIcon;
  badge?: string;
  onClick: () => void;
  disabled?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={[
        "group flex w-full items-center gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02]",
        "px-4 py-3.5 text-left transition-all duration-200",
        "hover:border-white/[0.1] hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40",
      ].join(" ")}
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] ring-1 ring-white/[0.05] transition-colors group-hover:bg-white/[0.08]">
        <Icon className="h-[17px] w-[17px] text-neutral-300" strokeWidth={1.75} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate text-[14px] font-semibold text-white">{title}</p>
          {badge ? (
            <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
              {badge}
            </span>
          ) : null}
        </div>
        {subtitle ? (
          <p className="mt-0.5 truncate text-[12px] text-neutral-500">{subtitle}</p>
        ) : null}
      </div>
      {trailing ?? (
        <ChevronRight className="h-4 w-4 shrink-0 text-neutral-600 transition-transform group-hover:translate-x-0.5 group-hover:text-neutral-400" />
      )}
    </button>
  );
}

export function ModulePrimaryButton({
  children,
  onClick,
  disabled = false,
  loading = false,
  icon: Icon,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  icon?: LucideIcon;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-[12px] font-semibold text-black transition-colors hover:bg-neutral-200 disabled:opacity-50"
    >
      {loading ? (
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-black/20 border-t-black" />
      ) : Icon ? (
        <Icon className="h-4 w-4" />
      ) : null}
      {children}
    </button>
  );
}

export function ModuleSecondaryButton({
  children,
  onClick,
  disabled = false,
  loading = false,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-2 text-[12px] font-semibold text-neutral-200 transition-colors hover:bg-white/[0.06] disabled:opacity-50"
    >
      {loading ? (
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/20 border-t-white" />
      ) : null}
      {children}
    </button>
  );
}
