import {
  formatBytes,
  formatPercent,
  formatPm2Uptime,
} from "../../hooks/useSshMonitor";
import { DashboardCard } from "../../components/ui/DashboardCard";
import type { Pm2Process, Pm2Summary } from "../../types/ssh";

const statusStyles: Record<string, string> = {
  online: "text-emerald-300",
  stopped: "text-neutral-400",
  launching: "text-sky-300",
  errored: "text-red-300",
  stopping: "text-amber-300",
};

function StatusDot({ status }: { status: string }) {
  const online = status === "online";
  return (
    <span
      className={[
        "inline-block h-1.5 w-1.5 rounded-full",
        online ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.5)]" : "bg-neutral-500",
      ].join(" ")}
    />
  );
}

function ProcessRow({ process }: { process: Pm2Process }) {
  return (
    <tr className="border-b border-white/[0.04] last:border-0 transition-colors hover:bg-white/[0.02]">
      <td className="py-3.5 pr-4 align-top">
        <div className="flex items-center gap-2">
          <StatusDot status={process.status} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold text-[#f8f9fa]">{process.name}</p>
            <p className="mt-0.5 font-mono text-[10px] text-neutral-500">ID {process.id}</p>
          </div>
        </div>
      </td>
      <td className="py-3.5 pr-4 align-top">
        <span className={`text-[11px] font-semibold uppercase tracking-wide ${statusStyles[process.status] ?? "text-neutral-400"}`}>
          {process.status}
        </span>
        <p className="mt-1 font-mono text-[10px] text-neutral-500">
          PID {process.pid ?? "—"} · {process.execMode}
        </p>
      </td>
      <td className="py-3.5 pr-4 align-top font-mono text-[12px] tabular-nums text-neutral-200">
        {formatPercent(process.cpuPercent)}
        <p className="mt-1 text-[10px] text-neutral-500">{process.interpreter}</p>
      </td>
      <td className="py-3.5 pr-4 align-top font-mono text-[12px] tabular-nums text-neutral-200">
        {formatBytes(process.memoryBytes)}
      </td>
      <td className="py-3.5 pr-4 align-top text-[12px] text-neutral-300">
        {formatPm2Uptime(process.uptimeMs)}
        <p className="mt-1 font-mono text-[10px] text-neutral-500">{process.restarts} restarts</p>
      </td>
      <td className="py-3.5 align-top">
        <p className="truncate font-mono text-[10px] text-neutral-400" title={process.scriptPath}>
          {process.scriptPath}
        </p>
        <p className="mt-1 truncate text-[10px] text-neutral-500" title={process.cwd}>
          {process.cwd}
        </p>
        {(process.version || process.args) && (
          <p className="mt-1 truncate text-[10px] text-neutral-600">
            {process.version ? `v${process.version}` : ""}
            {process.version && process.args ? " · " : ""}
            {process.args || ""}
          </p>
        )}
      </td>
    </tr>
  );
}

export function Pm2Panel({ pm2 }: { pm2: Pm2Summary }) {
  if (!pm2.installed) {
    return (
      <DashboardCard title="PM2 Process Manager" subtitle="Node.js process manager on this server">
        <div className="rounded-xl border border-dashed border-white/[0.08] bg-white/[0.02] px-5 py-10 text-center">
          <p className="text-[14px] font-semibold text-[#f8f9fa]">PM2 not installed</p>
          <p className="mt-1 text-[12px] text-neutral-500">PM2 was not found on this server PATH</p>
        </div>
      </DashboardCard>
    );
  }

  const sorted = [...pm2.processes].sort((a, b) => {
    if (a.status === "online" && b.status !== "online") return -1;
    if (b.status === "online" && a.status !== "online") return 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <DashboardCard
      title="PM2 Process Manager"
      subtitle="All registered applications and runtime health"
      action={
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-300">
            {pm2.runningCount} running
          </span>
          <span className="rounded-full bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold text-neutral-400">
            {pm2.totalCount} total
          </span>
          {pm2.version ? (
            <span className="text-[10px] font-medium text-neutral-500">v{pm2.version}</span>
          ) : null}
        </div>
      }
    >
      {sorted.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.08] bg-white/[0.02] px-5 py-10 text-center">
          <p className="text-[14px] font-semibold text-[#f8f9fa]">No PM2 processes</p>
          <p className="mt-1 text-[12px] text-neutral-500">Deploy an app to register it with PM2</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left">
            <thead>
              <tr className="border-b border-white/[0.06] text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
                <th className="pb-3 pr-4">Application</th>
                <th className="pb-3 pr-4">Status</th>
                <th className="pb-3 pr-4">CPU</th>
                <th className="pb-3 pr-4">Memory</th>
                <th className="pb-3 pr-4">Uptime</th>
                <th className="pb-3">Runtime</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((process) => (
                <ProcessRow key={`${process.id}-${process.name}`} process={process} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DashboardCard>
  );
}
