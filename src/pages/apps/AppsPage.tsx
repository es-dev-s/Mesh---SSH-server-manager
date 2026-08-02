import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Container,
  Database,
  Download,
  GitBranch,
  Globe,
  Loader2,
  Lock,
  Network,
  RefreshCw,
  Server,
  Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { LogTerminal } from "../../components/ui/LogTerminal";
import {
  ModulePrimaryButton,
  ModuleSecondaryButton,
  PageModule,
} from "../../components/ui/PageModule";
import type { DeployStep } from "../../types/deploy";
import {
  isInstallableAppId,
  type InstallableAppId,
  type InstallServerAppResult,
  type ServerAppStatus,
} from "../../types/apps";
import { getPageMeta } from "../page-config";
import { installServerAppRequest, useServerApps } from "./useServerApps";
import { useNavigationStore } from "../../stores/useNavigationStore";

const fieldClassName =
  "mt-1.5 w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18]";
const labelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

function appIcon(id: string) {
  if (id === "postgresql" || id === "redis") return Database;
  if (id === "docker") return Container;
  if (id === "nginx") return Globe;
  if (id === "node") return Terminal;
  if (id === "pm2") return Network;
  if (id === "git") return GitBranch;
  return Box;
}

function stepsToLines(steps: DeployStep[]): string[] {
  return steps.map((step) => {
    const mark = step.success ? "✓" : "✗";
    return `${mark} ${step.label} — ${step.detail}`;
  });
}

function statusLabel(installed: boolean, running: boolean): string {
  if (running) return "Running";
  if (installed) return "Installed";
  return "Not installed";
}

function statusTone(installed: boolean, running: boolean): string {
  if (running) return "border-emerald-500/25 bg-emerald-500/10 text-emerald-200";
  if (installed) return "border-amber-500/25 bg-amber-500/10 text-amber-100";
  return "border-white/[0.08] bg-white/[0.03] text-neutral-400";
}

function statusDot(installed: boolean, running: boolean): string {
  if (running) return "bg-emerald-400";
  if (installed) return "bg-amber-400";
  return "bg-neutral-600";
}

function installButtonLabel(app: ServerAppStatus, busy: boolean): string {
  if (busy) return "Installing…";
  if (app.running && app.id !== "docker" && app.id !== "git" && app.id !== "node") {
    return "Ready";
  }
  if (app.installed && !app.running) return "Repair / start";
  if (app.installed) return "Reinstall";
  return "Install";
}

function canInstall(app: ServerAppStatus): boolean {
  if (!app.installable || !isInstallableAppId(app.id)) return false;
  // Keep a clear CTA for missing packages; allow repair for stopped services.
  if (app.running && app.id !== "docker") return false;
  return true;
}

function projectsShortcut(app: ServerAppStatus): boolean {
  return (
    (app.id === "postgresql" || app.id === "redis") && app.running
  );
}

export function AppsPage() {
  const meta = getPageMeta("apps");
  const setPage = useNavigationStore((state) => state.setPage);
  const { overview, loading, error, refresh, isConnected } = useServerApps();

  const [sudoPassword, setSudoPassword] = useState("");
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installResult, setInstallResult] = useState<InstallServerAppResult | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [needsSudo, setNeedsSudo] = useState(false);
  const [pendingInstallAppId, setPendingInstallAppId] = useState<InstallableAppId | null>(null);

  const grouped = useMemo(() => {
    const apps = overview?.apps ?? [];
    const order = ["database", "infra", "runtime"];
    const labels: Record<string, string> = {
      database: "Databases",
      infra: "Infrastructure",
      runtime: "Deploy stack",
    };
    return order
      .map((category) => ({
        category,
        label: labels[category] ?? category,
        apps: apps.filter((app) => app.category === category),
      }))
      .filter((group) => group.apps.length > 0);
  }, [overview]);

  const summary = useMemo(() => {
    const apps = overview?.apps ?? [];
    const total = apps.length;
    const installed = apps.filter((app) => app.installed).length;
    const running = apps.filter((app) => app.running).length;
    const missing = apps.filter((app) => !app.installed && app.installable).length;
    return { total, installed, running, missing };
  }, [overview]);

  async function runInstall(appId: InstallableAppId, withSudo?: string) {
    setInstallingId(appId);
    setPendingInstallAppId(appId);
    setInstallError(null);
    setInstallResult(null);

    try {
      const result = await installServerAppRequest(appId, withSudo ?? sudoPassword);
      setInstallResult(result);
      setNeedsSudo(result.needsSudoPassword);
      if (result.success) {
        setSudoPassword("");
        setNeedsSudo(false);
        setPendingInstallAppId(null);
        await refresh();
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingId(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-white/[0.05] px-6 py-5">
        <PageHeader
          title={meta.title}
          subtitle={meta.description}
          actions={
            <ModuleSecondaryButton onClick={() => void refresh()} disabled={loading || !isConnected}>
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Refresh
            </ModuleSecondaryButton>
          }
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-5xl flex-col gap-5">
          <PageModule
            icon={Box}
            title="Server apps"
            subtitle="Install and verify production packages on the connected Linux host. Each install runs over your SSH session with apt / fnm / npm."
          >
            {!isConnected ? (
              <p className="text-[13px] text-neutral-400">
                Connect an SSH profile in Settings, then return here to scan and install services.
              </p>
            ) : null}
            {error ? <p className="text-[13px] text-red-300">{error}</p> : null}

            {overview && isConnected ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px]">
                <span className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-neutral-400">
                  Host <span className="text-neutral-200">{overview.serverHost}</span>
                </span>
                <span className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-neutral-400">
                  {summary.installed}/{summary.total} installed
                </span>
                <span className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-neutral-400">
                  {summary.running} running
                </span>
                {summary.missing > 0 ? (
                  <span className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-1 text-amber-100/90">
                    {summary.missing} ready to install
                  </span>
                ) : null}
              </div>
            ) : null}

            {(needsSudo || installResult?.needsSudoPassword) && isConnected ? (
              <div className="mt-4 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3">
                <div className="flex items-start gap-2 text-[13px] text-amber-100">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">Sudo password required</p>
                    <p className="mt-1 text-[12px] text-amber-200/80">
                      Package installs use apt on Debian/Ubuntu. Enter your SSH user&apos;s sudo
                      password — it is only used on the remote host for this install.
                    </p>
                    <label className={`mt-3 block ${labelClassName}`}>Sudo password</label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={sudoPassword}
                      onChange={(event) => setSudoPassword(event.target.value)}
                      className={fieldClassName}
                      placeholder="••••••••"
                    />
                    {pendingInstallAppId && sudoPassword.trim() ? (
                      <div className="mt-3">
                        <ModulePrimaryButton
                          icon={Download}
                          onClick={() => void runInstall(pendingInstallAppId, sudoPassword)}
                          disabled={installingId !== null}
                        >
                          Continue install
                        </ModulePrimaryButton>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="mt-6 space-y-8">
              {grouped.map((group) => (
                <div key={group.category}>
                  <p className={labelClassName}>{group.label}</p>
                  <ul className="mt-3 space-y-2.5">
                    {group.apps.map((app) => {
                      const Icon = appIcon(app.id);
                      const busy = installingId === app.id;
                      const showInstall = canInstall(app);
                      const showProjects = projectsShortcut(app);
                      return (
                        <li
                          key={app.id}
                          className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-[#0c0c0d]/55 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.04] ring-1 ring-white/[0.05]">
                              <Icon className="h-4 w-4 text-neutral-200" strokeWidth={1.75} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-[14px] font-semibold tracking-tight text-white">
                                  {app.name}
                                </p>
                                <span
                                  className={[
                                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium",
                                    statusTone(app.installed, app.running),
                                  ].join(" ")}
                                >
                                  <span
                                    className={[
                                      "h-1.5 w-1.5 rounded-full",
                                      statusDot(app.installed, app.running),
                                    ].join(" ")}
                                  />
                                  {statusLabel(app.installed, app.running)}
                                </span>
                              </div>
                              <p className="mt-1 text-[12px] leading-relaxed text-neutral-500">
                                {app.description}
                              </p>
                              {app.detail ? (
                                <p className="mt-1 truncate font-mono text-[11px] text-neutral-600">
                                  {app.detail}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                            {showProjects ? (
                              <ModuleSecondaryButton onClick={() => setPage("projects")}>
                                Open Projects
                              </ModuleSecondaryButton>
                            ) : null}
                            {app.id === "nginx" && app.running ? (
                              <ModuleSecondaryButton onClick={() => setPage("proxy")}>
                                Open Proxy
                              </ModuleSecondaryButton>
                            ) : null}
                            {showInstall ? (
                              <ModulePrimaryButton
                                icon={busy ? undefined : Download}
                                loading={busy}
                                disabled={!isConnected || installingId !== null}
                                onClick={() => void runInstall(app.id as InstallableAppId)}
                              >
                                {installButtonLabel(app, busy)}
                              </ModulePrimaryButton>
                            ) : app.installable && app.running ? (
                              <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3.5 py-2 text-[12px] font-semibold text-emerald-200">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Active
                              </span>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>

            {installError ? (
              <p className="mt-4 text-[13px] text-red-300">{installError}</p>
            ) : null}

            {installResult ? (
              <div className="mt-4 space-y-3">
                <div
                  className={[
                    "rounded-xl border px-4 py-3 text-[13px]",
                    installResult.success
                      ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-200"
                      : "border-red-500/20 bg-red-500/5 text-red-200",
                  ].join(" ")}
                >
                  <div className="flex items-start gap-2">
                    {installResult.success ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <p>{installResult.message}</p>
                  </div>
                </div>
                {installResult.steps.length > 0 ? (
                  <LogTerminal
                    lines={stepsToLines(installResult.steps)}
                    title="Install log"
                    subtitle={installResult.success ? "Completed" : "Failed"}
                  />
                ) : null}
              </div>
            ) : null}

            <div className="mt-8 flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-[12px] text-neutral-400">
              <Server className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
              <p>
                Installs are idempotent where possible. You can also bootstrap the full stack from{" "}
                <button
                  type="button"
                  className="text-neutral-200 underline-offset-2 hover:underline"
                  onClick={() => setPage("server")}
                >
                  Server → Configure server
                </button>
                .
              </p>
            </div>
          </PageModule>
        </div>
      </div>
    </div>
  );
}
