import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { LogTerminal } from "../../components/ui/LogTerminal";
import {
  ModulePrimaryButton,
  ModuleRowButton,
  ModuleSecondaryButton,
  PageModule,
} from "../../components/ui/PageModule";
import type {
  BackupEntry,
  BackupOperationResult,
  BackupStep,
} from "../../types/backup";
import {
  formatBackupDate,
  formatBackupSize,
} from "../../types/backup";
import { getPageMeta } from "../page-config";
import {
  createDbBackupRequest,
  restoreDbBackupRequest,
  useBackupOperations,
} from "./useBackupOperations";

const fieldClassName =
  "mt-1.5 w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18]";
const labelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

function stepsToLines(steps: BackupStep[]): string[] {
  return steps.map((step) => {
    const detail = step.detail ? ` — ${step.detail}` : "";
    return `[${step.status}] ${step.label}${detail}`;
  });
}

function OperationSummary({ result }: { result: BackupOperationResult | null }) {
  if (!result) return null;
  return (
    <div className="space-y-3">
      <div
        className={[
          "rounded-xl border px-4 py-3 text-[13px]",
          result.success
            ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-200"
            : "border-red-500/20 bg-red-500/5 text-red-200",
        ].join(" ")}
      >
        <div className="flex items-start gap-2">
          {result.success ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <p>{result.message}</p>
        </div>
      </div>
      {result.verification ? (
        <div className="rounded-xl border border-white/[0.06] bg-[#0c0c0d]/60 px-4 py-3 text-[12px] text-neutral-300">
          <p className="font-semibold text-neutral-200">Migration verification</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <div>
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">Source</p>
              <p>
                {result.verification.source.tableCount} tables ·{" "}
                {result.verification.source.totalRows.toLocaleString()} rows
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">Target before</p>
              <p>
                {result.verification.targetBefore.tableCount} tables ·{" "}
                {result.verification.targetBefore.totalRows.toLocaleString()} rows
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">Target after</p>
              <p>
                {result.verification.targetAfter.tableCount} tables ·{" "}
                {result.verification.targetAfter.totalRows.toLocaleString()} rows
              </p>
            </div>
          </div>
          <p className="mt-2 text-neutral-500">
            Dump SHA-256: {result.verification.dumpSha256.slice(0, 16)}… ·{" "}
            {formatBackupSize(result.verification.dumpBytes)}
          </p>
        </div>
      ) : null}
      {result.steps.length > 0 ? (
        <LogTerminal
          lines={stepsToLines(result.steps)}
          title="Operation log"
          subtitle={result.success ? "Completed" : "Failed"}
        />
      ) : null}
    </div>
  );
}

function BackupRow({
  backup,
  onRestore,
  restoring,
}: {
  backup: BackupEntry;
  onRestore: (backup: BackupEntry) => void;
  restoring: boolean;
}) {
  return (
    <ModuleRowButton
      icon={Archive}
      title={backup.fileName}
      subtitle={`${backup.engine} · ${backup.resourceName} · ${formatBackupSize(backup.sizeBytes)} · ${formatBackupDate(backup.createdAt)}`}
      badge={
        backup.tableCount != null
          ? `${backup.tableCount} tables`
          : backup.rowCount != null
            ? `${backup.rowCount} keys`
            : undefined
      }
      onClick={() => onRestore(backup)}
      trailing={
        <ModuleSecondaryButton onClick={() => onRestore(backup)} disabled={restoring}>
          {restoring ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
          Restore
        </ModuleSecondaryButton>
      }
    />
  );
}

export function BackupMigrationsPage() {
  const meta = getPageMeta("backup");
  const { backups, inventory, loading, error, refresh, isConnected } =
    useBackupOperations();

  const [sudoPassword, setSudoPassword] = useState("");
  const [backupEngine, setBackupEngine] = useState<"postgresql" | "redis">("postgresql");
  const [backupResource, setBackupResource] = useState("");
  const [redisDbIndex, setRedisDbIndex] = useState("0");
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [backupResult, setBackupResult] = useState<BackupOperationResult | null>(null);

  const [restoreTarget, setRestoreTarget] = useState("");
  const [restoreConfirm, setRestoreConfirm] = useState("");
  const [selectedBackup, setSelectedBackup] = useState<BackupEntry | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<BackupOperationResult | null>(null);

  const postgresDatabases = useMemo(
    () => inventory?.postgresProjects.map((project) => project.name) ?? [],
    [inventory],
  );

  const redisDatabases = useMemo(
    () => inventory?.redisProjects.map((project) => project.dbIndex) ?? [],
    [inventory],
  );

  async function handleCreateBackup() {
    setCreatingBackup(true);
    setBackupResult(null);
    try {
      const result = await createDbBackupRequest({
        engine: backupEngine,
        resourceName:
          backupEngine === "redis"
            ? `db-${redisDbIndex}`
            : backupResource.trim(),
        redisDbIndex:
          backupEngine === "redis" ? Number(redisDbIndex) || 0 : undefined,
        sudoPassword: sudoPassword.trim() || undefined,
      });
      setBackupResult(result);
      if (result.success) await refresh();
    } catch (err) {
      setBackupResult({
        success: false,
        message: err instanceof Error ? err.message : String(err),
        steps: [],
      });
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleRestore() {
    if (!selectedBackup) return;
    setRestoring(true);
    setRestoreResult(null);
    try {
      const result = await restoreDbBackupRequest({
        remotePath: selectedBackup.remotePath,
        targetResourceName: restoreTarget.trim(),
        confirmName: restoreConfirm.trim(),
        sudoPassword: sudoPassword.trim() || undefined,
      });
      setRestoreResult(result);
      if (result.success) {
        setSelectedBackup(null);
        setRestoreConfirm("");
        await refresh();
      }
    } catch (err) {
      setRestoreResult({
        success: false,
        message: err instanceof Error ? err.message : String(err),
        steps: [],
      });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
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
          {!isConnected ? (
            <div className="rounded-2xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-[13px] text-amber-100">
              Connect to a server in Settings before creating backups or running migrations.
            </div>
          ) : null}

          {error ? (
            <div className="rounded-2xl border border-red-500/20 bg-red-500/5 px-4 py-3 text-[13px] text-red-200">
              {error}
            </div>
          ) : null}

          <PageModule
            icon={ShieldCheck}
            title="Safety model"
            subtitle="Source databases are read-only during backup. PostgreSQL cloning lives in Projects → select a DB → Migrate tab."
          >
            <ul className="space-y-2 text-[13px] leading-relaxed text-neutral-400">
              <li>PostgreSQL backups use `pg_dump` (custom format) with SHA-256 verification.</li>
              <li>Redis backups scan keys read-only and store logical dumps on the server.</li>
              <li>Restore requires typing the exact target database name to confirm.</li>
              <li>Backups are stored on the server at `~/mesh-backups/`.</li>
            </ul>
          </PageModule>

          <PageModule
            icon={Archive}
            title="Create backup"
            subtitle="Snapshot PostgreSQL or Redis so you can recover if a database dies."
            action={
              <ModulePrimaryButton
                onClick={() => void handleCreateBackup()}
                disabled={!isConnected || creatingBackup}
              >
                {creatingBackup ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <HardDriveDownload className="h-3.5 w-3.5" />
                )}
                Create backup
              </ModulePrimaryButton>
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label>
                <span className={labelClassName}>Engine</span>
                <select
                  className={fieldClassName}
                  value={backupEngine}
                  onChange={(event) =>
                    setBackupEngine(event.target.value as "postgresql" | "redis")
                  }
                >
                  <option value="postgresql">PostgreSQL</option>
                  <option value="redis">Redis</option>
                </select>
              </label>
              {backupEngine === "postgresql" ? (
                <label>
                  <span className={labelClassName}>Database</span>
                  <select
                    className={fieldClassName}
                    value={backupResource}
                    onChange={(event) => setBackupResource(event.target.value)}
                  >
                    <option value="">Select database…</option>
                    {postgresDatabases.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>
                  <span className={labelClassName}>Redis DB index</span>
                  <select
                    className={fieldClassName}
                    value={redisDbIndex}
                    onChange={(event) => setRedisDbIndex(event.target.value)}
                  >
                    {redisDatabases.length > 0
                      ? redisDatabases.map((index) => (
                          <option key={index} value={String(index)}>
                            db-{index}
                          </option>
                        ))
                      : ["0", "1", "2", "3", "4", "5"].map((index) => (
                          <option key={index} value={index}>
                            db-{index}
                          </option>
                        ))}
                  </select>
                </label>
              )}
              <label className="sm:col-span-2">
                <span className={labelClassName}>Sudo password (if required)</span>
                <input
                  type="password"
                  className={fieldClassName}
                  value={sudoPassword}
                  onChange={(event) => setSudoPassword(event.target.value)}
                  placeholder="Leave blank if passwordless sudo works"
                />
              </label>
            </div>
            <div className="mt-4">
              <OperationSummary result={backupResult} />
            </div>
          </PageModule>

          <PageModule
            icon={Database}
            title="Stored backups"
            subtitle={
              backups
                ? `${backups.backups.length} backup(s) on ${backups.serverHost}`
                : "Server backup inventory"
            }
          >
            {loading && !backups ? (
              <div className="flex items-center gap-2 text-[13px] text-neutral-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading backups…
              </div>
            ) : backups && backups.backups.length > 0 ? (
              <div className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.06]">
                {backups.backups.map((backup) => (
                  <BackupRow
                    key={backup.id}
                    backup={backup}
                    restoring={restoring && selectedBackup?.id === backup.id}
                    onRestore={(entry) => {
                      setSelectedBackup(entry);
                      setRestoreTarget(
                        entry.engine === "redis"
                          ? entry.resourceName
                          : entry.resourceName,
                      );
                      setRestoreConfirm("");
                      setRestoreResult(null);
                    }}
                  />
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-neutral-500">No backups yet. Create one above.</p>
            )}

            {selectedBackup ? (
              <div className="mt-4 rounded-xl border border-white/[0.08] bg-[#0c0c0d]/70 p-4">
                <p className="text-[13px] font-semibold text-neutral-200">
                  Restore {selectedBackup.fileName}
                </p>
                <p className="mt-1 text-[12px] text-neutral-500">
                  {formatBackupSize(selectedBackup.sizeBytes)}
                  {selectedBackup.sha256
                    ? ` · SHA-256 ${selectedBackup.sha256.slice(0, 12)}…`
                    : ""}
                </p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label>
                    <span className={labelClassName}>Target</span>
                    <input
                      className={fieldClassName}
                      value={restoreTarget}
                      onChange={(event) => setRestoreTarget(event.target.value)}
                      placeholder={
                        selectedBackup.engine === "redis" ? "db-0" : "database_name"
                      }
                    />
                  </label>
                  <label>
                    <span className={labelClassName}>Type target name to confirm</span>
                    <input
                      className={fieldClassName}
                      value={restoreConfirm}
                      onChange={(event) => setRestoreConfirm(event.target.value)}
                      placeholder={restoreTarget || "exact name"}
                    />
                  </label>
                </div>
                <div className="mt-4 flex gap-2">
                  <ModulePrimaryButton
                    onClick={() => void handleRestore()}
                    disabled={
                      restoring ||
                      !restoreTarget.trim() ||
                      restoreConfirm.trim() !== restoreTarget.trim()
                    }
                  >
                    {restoring ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    Restore backup
                  </ModulePrimaryButton>
                  <ModuleSecondaryButton onClick={() => setSelectedBackup(null)}>
                    Cancel
                  </ModuleSecondaryButton>
                </div>
                <div className="mt-4">
                  <OperationSummary result={restoreResult} />
                </div>
              </div>
            ) : null}
          </PageModule>
        </div>
      </div>
    </div>
  );
}
