import { useSshStore } from "../../hooks/useSshMonitor";
import { PageHeader } from "../../components/ui/PageHeader";
import { DashboardPlaceholder, DeviceDashboard } from "./DeviceDashboard";

export function HomePage() {
  const snapshot = useSshStore((state) => state.snapshot);
  const hasMetrics = snapshot.specs && snapshot.storage;
  const isLive = snapshot.state === "connected";

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-6">
      <PageHeader
        title={snapshot.name}
        subtitle={`${snapshot.user}@${snapshot.host}:${snapshot.port}`}
        connectionState={snapshot.state}
      />

      <div className="mt-6 min-h-0 flex-1">
        {hasMetrics ? (
          <div className="space-y-5">
            {!isLive && (
              <p className="text-[12px] text-neutral-500">
                Showing last known metrics while the session recovers…
              </p>
            )}
            <DeviceDashboard
              specs={snapshot.specs!}
              storage={snapshot.storage!}
              pm2={snapshot.pm2}
              stale={!isLive}
            />
          </div>
        ) : (
          <DashboardPlaceholder
            title={
              snapshot.state === "misconfigured"
                ? "SSH setup required"
                : snapshot.state === "connected"
                  ? "Loading device metrics"
                  : "Establishing secure connection"
            }
            description={
              snapshot.lastError ??
              snapshot.statusMessage ??
              "The connection manager will authenticate, collect device specs, and populate this dashboard automatically."
            }
            loading={snapshot.state === "connecting" || snapshot.state === "reconnecting"}
          />
        )}
      </div>
    </div>
  );
}
