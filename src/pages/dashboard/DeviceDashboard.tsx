import { useState, useEffect } from "react";
import { formatBytes, formatUptime } from "../../hooks/useSshMonitor";
import { AppLogo } from "../../components/brand/AppLogo";
import { DashboardCard, MetricTile } from "../../components/ui/DashboardCard";
import type { DeviceSpecs, Pm2Summary, StorageSummary } from "../../types/ssh";
import { Pm2Panel } from "./Pm2Panel";

interface TelemetryChartProps {
  history: number[];
  title: string;
  subtitle: string;
  value: string;
  strokeColor: string;
  stopColor: string;
  gradientId: string;
}

function TelemetryChart({
  history,
  title,
  subtitle,
  value,
  strokeColor,
  stopColor,
  gradientId,
}: TelemetryChartProps) {
  const width = 300;
  const height = 88;
  const data = history.length > 0 ? history : Array(15).fill(0);

  const points = data.map((val, idx) => {
    const x = data.length > 1 ? idx * (width / (data.length - 1)) : 0;
    const y = height - (Math.min(Math.max(val, 0), 100) / 100) * (height - 12) - 6;
    return { x, y };
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    points.length > 0 ? `${linePath} L ${width},${height} L 0,${height} Z` : "";
  const lastPoint = points[points.length - 1] ?? { x: 0, y: 0 };

  return (
    <div className="flex h-full min-h-[148px] flex-col rounded-xl border border-white/[0.05] bg-white/[0.02] p-4">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
            {title}
          </p>
          <p className="mt-1 text-[18px] font-semibold tracking-tight text-[#f8f9fa]">{value}</p>
        </div>
        <span className="rounded-full bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-neutral-400">
          {subtitle}
        </span>
      </div>
      <div className="mt-auto h-[88px] w-full">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-full w-full" preserveAspectRatio="none">
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stopColor} stopOpacity="0.25" />
              <stop offset="100%" stopColor={stopColor} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((ratio) => (
            <line
              key={ratio}
              x1="0"
              y1={height * ratio}
              x2={width}
              y2={height * ratio}
              stroke="rgba(255,255,255,0.04)"
              strokeDasharray="3,4"
            />
          ))}
          {areaPath ? <path d={areaPath} fill={`url(#${gradientId})`} /> : null}
          {linePath ? (
            <path
              d={linePath}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          <circle cx={lastPoint.x} cy={lastPoint.y} r="3.5" fill={strokeColor} />
        </svg>
      </div>
    </div>
  );
}

function LoadBarChart({ specs }: { specs: DeviceSpecs }) {
  const coreCount = Math.max(specs.cpuCores, 1);
  const loads = [
    { label: "1 min", value: specs.loadAverage1m, percent: Math.min((specs.loadAverage1m / coreCount) * 100, 100) },
    { label: "5 min", value: specs.loadAverage5m, percent: Math.min((specs.loadAverage5m / coreCount) * 100, 100) },
    { label: "15 min", value: specs.loadAverage15m, percent: Math.min((specs.loadAverage15m / coreCount) * 100, 100) },
  ];

  return (
    <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] p-4">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
        Load average
      </p>
      <div className="mt-4 space-y-3">
        {loads.map((item) => (
          <div key={item.label}>
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="text-neutral-400">{item.label}</span>
              <span className="font-mono text-neutral-200">{item.value.toFixed(2)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-white/70 to-white/30 transition-all duration-500"
                style={{ width: `${item.percent}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MemoryBreakdownChart({ specs }: { specs: DeviceSpecs }) {
  const ramUsedPct =
    specs.memoryTotalBytes > 0
      ? (specs.memoryUsedBytes / specs.memoryTotalBytes) * 100
      : 0;
  const swapUsedPct =
    specs.swapTotalBytes > 0 ? (specs.swapUsedBytes / specs.swapTotalBytes) * 100 : 0;

  return (
    <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] p-4">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
        Memory breakdown
      </p>
      <div className="mt-4 space-y-4">
        {[
          {
            label: "RAM used",
            value: `${formatBytes(specs.memoryUsedBytes)} / ${formatBytes(specs.memoryTotalBytes)}`,
            percent: ramUsedPct,
            color: "bg-sky-400",
          },
          {
            label: "Swap used",
            value: `${formatBytes(specs.swapUsedBytes)} / ${formatBytes(specs.swapTotalBytes)}`,
            percent: swapUsedPct,
            color: "bg-violet-400",
          },
        ].map((item) => (
          <div key={item.label}>
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="text-neutral-400">{item.label}</span>
              <span className="truncate font-mono text-neutral-200">{item.value}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
              <div
                className={`h-full rounded-full ${item.color} transition-all duration-500`}
                style={{ width: `${Math.min(item.percent, 100)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ResourceTelemetryPanel({
  specs,
  cpuHistory,
  ramHistory,
}: {
  specs: DeviceSpecs;
  cpuHistory: number[];
  ramHistory: number[];
}) {
  const coreCount = Math.max(specs.cpuCores, 1);
  const cpuPercent = Math.min((specs.loadAverage1m / coreCount) * 100, 100);
  const memoryPercent =
    specs.memoryTotalBytes > 0
      ? (specs.memoryUsedBytes / specs.memoryTotalBytes) * 100
      : 0;

  return (
    <DashboardCard
      title="Real-time Telemetry"
      subtitle="CPU load queue and physical RAM utilization history"
    >
      <div className="grid h-full gap-4 md:grid-cols-2">
        <TelemetryChart
          history={cpuHistory}
          title="CPU utilization"
          subtitle={`${coreCount} cores`}
          value={`${cpuPercent.toFixed(0)}%`}
          strokeColor="#f5f5f7"
          stopColor="#ffffff"
          gradientId="cpuGrad"
        />
        <TelemetryChart
          history={ramHistory}
          title="RAM utilization"
          subtitle={`Free ${formatBytes(specs.memoryAvailableBytes)}`}
          value={`${memoryPercent.toFixed(0)}%`}
          strokeColor="#0a84ff"
          stopColor="#0a84ff"
          gradientId="ramGrad"
        />
      </div>
    </DashboardCard>
  );
}

function StorageTelemetryPanel({ storage }: { storage: StorageSummary }) {
  const usedPercent = Math.min(Math.max(storage.filesystemUsedPercent, 0), 100);
  const sortedVolumes = [...storage.volumes].sort((a, b) => b.totalBytes - a.totalBytes);

  return (
    <DashboardCard title="Storage Telemetry" subtitle="Physical disks and mounted partitions">
      <div className="flex h-full flex-col gap-5">
        <div className="flex items-center gap-4 overflow-hidden rounded-xl border border-white/[0.05] bg-white/[0.02] p-4">
          <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden">
            <svg
              viewBox="0 0 80 80"
              className="h-full w-full -rotate-90"
              preserveAspectRatio="xMidYMid meet"
            >
              <circle
                cx="40"
                cy="40"
                r="32"
                fill="transparent"
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="6"
              />
              <circle
                cx="40"
                cy="40"
                r="32"
                fill="transparent"
                stroke="#f5f5f7"
                strokeWidth="6"
                strokeDasharray={2 * Math.PI * 32}
                strokeDashoffset={2 * Math.PI * 32 * (1 - usedPercent / 100)}
                strokeLinecap="round"
                className="transition-all duration-700 ease-out"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <p className="text-[14px] font-semibold leading-none text-[#f8f9fa]">
                {usedPercent.toFixed(0)}%
              </p>
              <p className="mt-0.5 text-[8px] uppercase tracking-wide text-neutral-500">used</p>
            </div>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
              Total filesystem
            </p>
            <p className="mt-1 text-[18px] font-semibold tracking-tight text-[#f8f9fa]">
              {formatBytes(storage.filesystemUsedBytes)}
            </p>
            <p className="mt-1 text-[12px] text-neutral-500">
              of {formatBytes(storage.filesystemTotalBytes)} · {formatBytes(storage.filesystemAvailableBytes)} free
            </p>
            <p className="mt-1 text-[11px] text-neutral-600">
              Physical capacity {formatBytes(storage.physicalTotalBytes)}
            </p>
          </div>
        </div>

        <div className="min-h-0 flex-1">
          <p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
            Mounted partitions
          </p>
          <div className="max-h-[220px] space-y-2 overflow-y-auto pr-1">
            {sortedVolumes.map((volume) => {
              const volUsedPercent = Math.min(Math.max(volume.usedPercent, 0), 100);
              return (
                <div
                  key={`${volume.filesystem}-${volume.mountPoint}`}
                  className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-semibold text-[#f8f9fa]">{volume.mountPoint}</p>
                      <p className="truncate text-[10px] text-neutral-500">{volume.filesystem}</p>
                    </div>
                    <div className="shrink-0 text-right text-[10px] tabular-nums text-neutral-400">
                      <p>{formatBytes(volume.usedBytes)} / {formatBytes(volume.totalBytes)}</p>
                      <p className="mt-0.5">{volUsedPercent.toFixed(0)}%</p>
                    </div>
                  </div>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/[0.05]">
                    <div
                      className="h-full rounded-full bg-white/35 transition-all duration-500"
                      style={{ width: `${volUsedPercent}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DashboardCard>
  );
}

function HardwareSpecsPanel({
  specs,
  storage,
  cpuHistory,
  ramHistory,
}: {
  specs: DeviceSpecs;
  storage: StorageSummary;
  cpuHistory: number[];
  ramHistory: number[];
}) {
  const coreCount = Math.max(specs.cpuCores, 1);
  const cpuPercent = Math.min((specs.loadAverage1m / coreCount) * 100, 100);

  return (
    <DashboardCard
      title="Hardware Profile & OS Details"
      subtitle="Core physical specifications and kernel metadata"
    >
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="grid gap-3 sm:grid-cols-2 xl:col-span-5">
          <MetricTile label="Hostname" value={specs.hostname} />
          <MetricTile label="Architecture" value={specs.architecture} />
          <MetricTile label="Operating system" value={specs.osName} />
          <MetricTile label="Kernel" value={specs.kernel} />
          <MetricTile
            label="Processor"
            value={specs.cpuModel}
            hint={`${specs.cpuCores} cores · ${specs.cpuThreads} threads · ${cpuPercent.toFixed(0)}% load`}
          />
          <MetricTile label="System uptime" value={formatUptime(specs.uptimeSeconds)} />
          <MetricTile
            label="Physical storage"
            value={formatBytes(storage.physicalTotalBytes)}
            hint={`${storage.volumes.length} mounted volume${storage.volumes.length === 1 ? "" : "s"}`}
          />
          <MetricTile
            label="Load balance"
            value={`${specs.loadAverage1m.toFixed(2)} · ${specs.loadAverage5m.toFixed(2)} · ${specs.loadAverage15m.toFixed(2)}`}
            hint="1m · 5m · 15m averages"
          />
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:col-span-7">
          <LoadBarChart specs={specs} />
          <MemoryBreakdownChart specs={specs} />
          <div className="md:col-span-2">
            <div className="grid gap-4 md:grid-cols-2">
              <TelemetryChart
                history={cpuHistory}
                title="CPU trend"
                subtitle="Rolling sample"
                value={`${cpuPercent.toFixed(0)}%`}
                strokeColor="#f5f5f7"
                stopColor="#ffffff"
                gradientId="hwCpuGrad"
              />
              <TelemetryChart
                history={ramHistory}
                title="RAM trend"
                subtitle="Rolling sample"
                value={`${formatBytes(specs.memoryUsedBytes)}`}
                strokeColor="#0a84ff"
                stopColor="#0a84ff"
                gradientId="hwRamGrad"
              />
            </div>
          </div>
        </div>
      </div>
    </DashboardCard>
  );
}

export function DeviceDashboard({
  specs,
  storage,
  pm2,
  stale = false,
}: {
  specs: DeviceSpecs;
  storage: StorageSummary;
  pm2: Pm2Summary | null;
  stale?: boolean;
}) {
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [ramHistory, setRamHistory] = useState<number[]>([]);

  useEffect(() => {
    const coreCount = Math.max(specs.cpuCores, 1);
    const cpuUtil = Math.min((specs.loadAverage1m / coreCount) * 100, 100);
    const ramUtil =
      specs.memoryTotalBytes > 0
        ? (specs.memoryUsedBytes / specs.memoryTotalBytes) * 100
        : 0;

    setCpuHistory((prev) => {
      const seed = prev.length === 0 ? Array(15).fill(cpuUtil) : [...prev, cpuUtil];
      return seed.length > 15 ? seed.slice(-15) : seed;
    });

    setRamHistory((prev) => {
      const seed = prev.length === 0 ? Array(15).fill(ramUtil) : [...prev, ramUtil];
      return seed.length > 15 ? seed.slice(-15) : seed;
    });
  }, [specs]);

  return (
    <div className={`space-y-5 transition-opacity duration-300 ${stale ? "opacity-75" : ""}`}>
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2 lg:min-h-[460px]">
        <StorageTelemetryPanel storage={storage} />
        <ResourceTelemetryPanel specs={specs} cpuHistory={cpuHistory} ramHistory={ramHistory} />
      </div>

      <HardwareSpecsPanel
        specs={specs}
        storage={storage}
        cpuHistory={cpuHistory}
        ramHistory={ramHistory}
      />

      {pm2 ? <Pm2Panel pm2={pm2} /> : null}
    </div>
  );
}

export function DashboardPlaceholder({
  title,
  description,
  loading = false,
}: {
  title: string;
  description: string;
  loading?: boolean;
}) {
  return (
    <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.02] px-6 text-center backdrop-blur-md">
      <AppLogo size="lg" className="mb-4 opacity-90" />
      {loading ? (
        <div className="mb-4 h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-white" />
      ) : null}
      <p className="text-[16px] font-semibold tracking-tight text-[#f8f9fa]">{title}</p>
      <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-neutral-500">{description}</p>
    </div>
  );
}
