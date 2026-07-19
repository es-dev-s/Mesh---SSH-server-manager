import type { ReactNode } from "react";
import { ConnectionStatusBadge } from "../../pages/dashboard/ConnectionStatusBadge";

export function PageHeader({
  title,
  subtitle,
  actions,
  connectionState,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  connectionState?: Parameters<typeof ConnectionStatusBadge>[0]["state"];
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0">
        <h2 className="text-[22px] font-semibold tracking-tight text-[#f8f9fa]">{title}</h2>
        {subtitle ? (
          <p className="mt-1 text-[13px] text-neutral-500">{subtitle}</p>
        ) : null}
      </div>
      <div className="flex items-center gap-3">
        {actions}
        {connectionState ? <ConnectionStatusBadge state={connectionState} /> : null}
      </div>
    </div>
  );
}
