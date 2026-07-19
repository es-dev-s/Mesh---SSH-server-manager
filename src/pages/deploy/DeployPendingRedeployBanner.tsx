import { AlertTriangle, Rocket } from "lucide-react";

export function DeployPendingRedeployBanner({
  changes,
  busy,
  onRedeploy,
}: {
  changes: string[];
  busy: boolean;
  onRedeploy: () => void;
}) {
  const summary =
    changes.length === 1
      ? changes[0]
      : changes.length === 2
        ? `${changes[0]} and ${changes[1]}`
        : `${changes.slice(0, -1).join(", ")}, and ${changes[changes.length - 1]}`;

  return (
    <div className="mb-4 overflow-hidden rounded-2xl border border-amber-500/25 bg-gradient-to-br from-amber-500/[0.12] via-amber-500/[0.06] to-transparent shadow-[0_12px_40px_rgba(245,158,11,0.08)]">
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 ring-1 ring-amber-400/25">
          <AlertTriangle className="h-4 w-4 text-amber-300" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-amber-100">Redeploy required</p>
          <p className="mt-1 text-[11px] leading-relaxed text-amber-100/75">
            You changed {summary}. The running app still uses the previous config until you
            redeploy with a full install, build, and restart.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={onRedeploy}
            className="mt-3 inline-flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-[11px] font-semibold text-black transition-colors hover:bg-amber-400 disabled:opacity-50"
          >
            <Rocket className="h-3.5 w-3.5" />
            Apply & redeploy
          </button>
        </div>
      </div>
    </div>
  );
}
